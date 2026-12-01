<?php

namespace App\Http\Controllers;

use App\Models\Role;
use App\Models\SystemLog;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class AuthController extends Controller
{
    /**
     * Log in a user and issue a Sanctum API token.
     * Enforces brute-force rate limiting (5 failed attempts -> 5 min lockout).
     */
    public function login(Request $request)
    {
        $request->validate([
            'login' => 'nullable|string|required_without:email',
            'email' => 'nullable|email|required_without:login',
            'password' => 'required|string',
        ]);

        $identifier = trim((string) $request->input('login', $request->email));
        $throttleKey = 'login:' . strtolower($identifier) . '|' . $request->ip();

        if (RateLimiter::tooManyAttempts($throttleKey, 5)) {
            $seconds = RateLimiter::availableIn($throttleKey);
            $mins = max(1, (int) ceil($seconds / 60));
            throw ValidationException::withMessages([
                'email' => ["Too many failed login attempts. Account login is temporarily locked for {$mins} minute(s)."],
            ]);
        }

        $user = User::where('username', $identifier)
            ->orWhere('email', $identifier)
            ->first();

        if (! $user || ! Hash::check($request->password, $user->password)) {
            RateLimiter::hit($throttleKey, 300); // 5-minute window

            if (RateLimiter::attempts($throttleKey) === 5 && $user) {
                try {
                    $lockLog = SystemLog::create([
                        'user_id' => $user->user_id,
                        'action' => 'Login Temporarily Locked (5 Failed Attempts)',
                    ]);
                    \App\Events\UserActivityLogged::dispatch($lockLog);
                } catch (\Throwable $e) {
                    Log::warning('Audit log error on lockout: ' . $e->getMessage());
                }
                $this->sendSecurityAlertEmail(
                    $user,
                    'Security Alert: Multiple Failed Login Attempts',
                    'We detected 5 consecutive failed sign-in attempts on your HJY Trucking account. Sign-in from that device has been temporarily locked for 5 minutes. If this was not you, reset your password immediately using Forgot Password.'
                );
            }

            throw ValidationException::withMessages([
                'email' => ['The provided credentials are incorrect.'],
            ]);
        }

        if ($user->status !== 'active') {
            throw ValidationException::withMessages([
                'email' => ["This account is {$user->status} and cannot log in."],
            ]);
        }

        RateLimiter::clear($throttleKey);

        // If Two-Factor Authentication is enabled, issue a 6-digit Gmail OTP challenge before granting a token
        if ($user->two_factor_enabled && !empty($user->email)) {
            $code = (string) random_int(100000, 999999);
            $challengeToken = Str::random(64);

            Cache::put("login_2fa:{$challengeToken}", [
                'user_id' => $user->user_id,
                'code_hash' => Hash::make($code),
                'attempts' => 0,
            ], now()->addMinutes(10));

            try {
                $this->sendTwoFactorCodeEmail($user, $code);
            } catch (\Throwable $e) {
                Cache::forget("login_2fa:{$challengeToken}");
                Log::error('Failed to send 2FA verification email: ' . $e->getMessage());
                return response()->json([
                    'message' => 'Could not send 2FA verification email right now. Please check mail settings or try again.',
                ], 500);
            }

            $masked = $this->maskEmail($user->email);

            return response()->json([
                'requires_2fa' => true,
                'two_factor_token' => $challengeToken,
                'email_masked' => $masked,
                'message' => "A 6-digit 2FA verification code has been sent to {$masked} (valid for 10 minutes).",
            ]);
        }

        return $this->completeLoginResponse($user, 'Logged In');
    }

    /**
     * Step 2 of 2FA Login: Verify the 6-digit Gmail OTP and issue the Sanctum token.
     */
    public function verifyTwoFactor(Request $request)
    {
        $validated = $request->validate([
            'two_factor_token' => 'required|string',
            'code' => 'required|string|size:6',
        ]);

        $cacheKey = 'login_2fa:' . $validated['two_factor_token'];
        $challenge = Cache::get($cacheKey);

        if (!$challenge || empty($challenge['user_id'])) {
            return response()->json([
                'message' => 'Your 2FA verification session has expired. Please sign in again.',
            ], 422);
        }

        if (($challenge['attempts'] ?? 0) >= 5) {
            Cache::forget($cacheKey);
            return response()->json([
                'message' => 'Too many incorrect 2FA codes. Please sign in again to request a new code.',
            ], 429);
        }

        if (!Hash::check(trim($validated['code']), $challenge['code_hash'])) {
            $challenge['attempts'] = ($challenge['attempts'] ?? 0) + 1;
            Cache::put($cacheKey, $challenge, now()->addMinutes(10));
            $remaining = max(0, 5 - $challenge['attempts']);
            return response()->json([
                'message' => $remaining > 0
                    ? "Incorrect 6-digit verification code. {$remaining} attempt(s) remaining."
                    : 'Too many incorrect 2FA codes. Please sign in again.',
            ], 422);
        }

        Cache::forget($cacheKey);

        $user = User::find($challenge['user_id']);
        if (!$user || $user->status !== 'active') {
            return response()->json([
                'message' => 'This account is inactive or unavailable.',
            ], 422);
        }

        return $this->completeLoginResponse($user, 'Logged In (2FA Verified)');
    }

    /**
     * Resend a fresh 6-digit Gmail OTP for an active 2FA login challenge.
     */
    public function resendTwoFactor(Request $request)
    {
        $validated = $request->validate([
            'two_factor_token' => 'required|string',
        ]);

        $cacheKey = 'login_2fa:' . $validated['two_factor_token'];
        $challenge = Cache::get($cacheKey);

        if (!$challenge || empty($challenge['user_id'])) {
            return response()->json([
                'message' => 'Your 2FA verification session has expired. Please sign in again.',
            ], 422);
        }

        $resendKey = 'login_2fa_resend:' . $validated['two_factor_token'];
        if (RateLimiter::tooManyAttempts($resendKey, 3)) {
            $seconds = RateLimiter::availableIn($resendKey);
            return response()->json([
                'message' => "Please wait {$seconds} second(s) before requesting another code.",
            ], 429);
        }
        RateLimiter::hit($resendKey, 60);

        $user = User::find($challenge['user_id']);
        if (!$user || $user->status !== 'active' || empty($user->email)) {
            Cache::forget($cacheKey);
            return response()->json([
                'message' => 'Account unavailable. Please sign in again.',
            ], 422);
        }

        $code = (string) random_int(100000, 999999);
        Cache::put($cacheKey, [
            'user_id' => $user->user_id,
            'code_hash' => Hash::make($code),
            'attempts' => 0,
        ], now()->addMinutes(10));

        try {
            $this->sendTwoFactorCodeEmail($user, $code);
        } catch (\Throwable $e) {
            Log::error('Failed to resend 2FA verification email: ' . $e->getMessage());
            return response()->json([
                'message' => 'Could not resend 2FA code right now. Please try again shortly.',
            ], 500);
        }

        $masked = $this->maskEmail($user->email);

        return response()->json([
            'message' => "A new 6-digit verification code has been sent to {$masked}.",
        ]);
    }

    /**
     * Enable or disable Email-based Two-Factor Authentication for the logged-in user.
     * Disabling requires current password verification.
     */
    public function toggleTwoFactor(Request $request)
    {
        $user = $request->user();

        $validated = $request->validate([
            'enabled' => 'required|boolean',
            'current_password' => 'nullable|string',
        ]);

        $enable = (bool) $validated['enabled'];

        if ($enable && empty($user->email)) {
            return response()->json([
                'message' => 'Please add a valid email address to your profile before enabling Two-Factor Authentication.',
            ], 422);
        }

        if (!$enable) {
            $currentPassword = (string) ($validated['current_password'] ?? '');
            if ($currentPassword === '' || !Hash::check($currentPassword, $user->password)) {
                throw ValidationException::withMessages([
                    'current_password' => ['Please enter your current password to disable Two-Factor Authentication.'],
                ]);
            }
        }

        $user->forceFill([
            'two_factor_enabled' => $enable,
        ])->save();

        try {
            $log = SystemLog::create([
                'user_id' => $user->user_id,
                'action' => $enable
                    ? 'Enabled Two-Factor Authentication (Email OTP)'
                    : 'Disabled Two-Factor Authentication',
            ]);
            \App\Events\UserActivityLogged::dispatch($log);
        } catch (\Throwable $e) {
            Log::warning('Audit log error on toggleTwoFactor: ' . $e->getMessage());
        }

        $this->sendSecurityAlertEmail(
            $user,
            $enable
                ? 'Security Notice: Two-Factor Authentication Enabled'
                : 'Security Notice: Two-Factor Authentication Disabled',
            $enable
                ? 'Two-Factor Authentication (Gmail 6-digit verification code) has been <strong>enabled</strong> on your HJY Trucking account. Future web sign-ins will require a verification code sent to this email.'
                : 'Two-Factor Authentication has been <strong>disabled</strong> on your HJY Trucking account. If you did not make this change, change your password and contact the administrator immediately.'
        );

        return response()->json([
            'message' => $enable
                ? 'Two-Factor Authentication enabled! A 6-digit Gmail verification code will be required on your next sign-in.'
                : 'Two-Factor Authentication has been disabled.',
            'user' => $user->fresh()->load(['role', 'driver']),
        ]);
    }

    private function completeLoginResponse(User $user, string $logAction)
    {
        $token = $user->createToken('auth_token')->plainTextToken;

        $user->load(['role', 'driver']);

        $loginLog = SystemLog::create([
            'user_id' => $user->user_id,
            'action' => $logAction,
        ]);

        try {
            \App\Events\UserActivityLogged::dispatch($loginLog);
        } catch (\Throwable $e) {
            Log::warning('Broadcast login error: ' . $e->getMessage());
        }

        $isCustomer = strcasecmp($user->role?->role_name ?? '', 'Customer') === 0;

        return response()->json([
            'user' => $user,
            'token' => $token,
            'token_type' => 'Bearer',
            'requires_verification' =>
                $isCustomer && !$user->email_verified_at,
            'requires_profile_setup' =>
                $isCustomer && !$user->profile_completed,
            'must_change_password' => (bool) $user->must_change_password,
            'password_age_days' => $user->password_age_days,
            'password_change_recommended' => (bool) $user->password_change_recommended,
        ]);
    }

    /**
     * Return the currently authenticated user (blocks inactive/deactivated users even with old tokens).
     */
    public function me(Request $request)
    {
        $user = $request->user()->load(['role', 'driver']);
        if ($user->status !== 'active') {
            $user->tokens()->delete();
            return response()->json(['message' => 'Account is inactive. Session revoked.'], 401);
        }
        if ($user->driver) {
            $user->driver->syncLeaveAndDutyStatus();
            $user->load(['role', 'driver.leaves']);
        }
        return $user;
    }

    /**
     * Revoke the token used for the current request (log out).
     */
    public function logout(Request $request)
    {
        $user = $request->user()?->load('driver');

        if ($user) {
            // Auto clock driver off-duty on logout unless they are currently mid-delivery or on leave
            if (
                $user->driver
                && $user->driver->availability_status === 'available'
                && !$user->driver->hasActiveDelivery()
            ) {
                $user->driver->update(['availability_status' => 'off_duty']);
            }
            // Automatically record logout system log
            $logoutLog = SystemLog::create([
                'user_id' => $user->user_id,
                'action' => 'Logged Out',
            ]);

            try {
                \App\Events\UserActivityLogged::dispatch($logoutLog);
            } catch (\Throwable $e) {
                Log::warning('Broadcast logout error: ' . $e->getMessage());
            }

            if ($user->currentAccessToken()) {
                $user->currentAccessToken()->delete();
            }
        }

        return response()->json([
            'message' => 'Logged out successfully.',
        ]);
    }

    /**
     * Change user password (forced first-login password rotation or self-service update).
     * Automatically revokes all OTHER active device sessions for security.
     */
    public function changePassword(Request $request)
    {
        $user = $request->user();

        $validated = $request->validate([
            'current_password' => 'required|string',
            'new_password' => 'required|string|min:6|confirmed',
        ]);

        if (!Hash::check($validated['current_password'], $user->password)) {
            throw ValidationException::withMessages([
                'current_password' => ['The current password you entered is incorrect.'],
            ]);
        }

        $user->forceFill([
            'password' => Hash::make($validated['new_password']),
            'must_change_password' => false,
            'password_changed_at' => now(),
        ])->save();

        // Kill all OTHER active tokens so any compromised device is immediately logged out
        $currentTokenId = $user->currentAccessToken()?->id;
        if ($currentTokenId) {
            $user->tokens()->where('id', '!=', $currentTokenId)->delete();
        }

        try {
            $log = SystemLog::create([
                'user_id' => $user->user_id,
                'action' => 'Changed Password (Other Sessions Revoked)',
            ]);
            \App\Events\UserActivityLogged::dispatch($log);
        } catch (\Throwable $e) {
            Log::warning('Broadcast password change error: ' . $e->getMessage());
        }

        $this->sendSecurityAlertEmail(
            $user,
            'Security Notice: Your Password Was Changed',
            'Your HJY Trucking account password was just updated, and all other active sessions have been logged out. If you did not make this change, contact the system administrator immediately.'
        );

        return response()->json([
            'message' => 'Password updated successfully! All other active sessions were signed out.',
            'user' => $user->fresh()->load(['role', 'driver']),
        ]);
    }

    /**
     * Step 1 of Web Forgot Password: Send a 6-digit OTP reset code to the user's Gmail.
     */
    public function forgotPassword(Request $request)
    {
        $validated = $request->validate([
            'email' => 'required|email',
        ]);

        $email = strtolower(trim($validated['email']));
        $throttleKey = 'forgot-pw:' . $email . '|' . $request->ip();

        if (RateLimiter::tooManyAttempts($throttleKey, 3)) {
            $seconds = RateLimiter::availableIn($throttleKey);
            $mins = max(1, (int) ceil($seconds / 60));
            return response()->json([
                'message' => "Too many reset code requests. Please wait {$mins} minute(s) before trying again.",
            ], 429);
        }

        RateLimiter::hit($throttleKey, 600); // 10-minute rate window

        $user = User::whereRaw('LOWER(email) = ?', [$email])->first();

        if (!$user) {
            return response()->json([
                'message' => 'Email is invalid or not found in our records. Please enter a registered email address.',
            ], 422);
        }

        if ($user->status !== 'active') {
            return response()->json([
                'message' => "This account is {$user->status} and cannot reset its password. Please contact an administrator.",
            ], 422);
        }

        $code = (string) random_int(100000, 999999);

        DB::table('password_reset_tokens')->updateOrInsert(
            ['email' => $email],
            [
                'token' => Hash::make($code),
                'created_at' => now(),
            ]
        );

        try {
            $this->sendPasswordResetCodeEmail($user, $code);
        } catch (\Throwable $e) {
            Log::error('Failed to send forgot-password OTP email: ' . $e->getMessage());
            return response()->json([
                'message' => 'Could not send reset email right now. Please check mail settings or contact an administrator.',
            ], 500);
        }

        try {
            $log = SystemLog::create([
                'user_id' => $user->user_id,
                'action' => 'Requested Password Reset Code',
            ]);
            \App\Events\UserActivityLogged::dispatch($log);
        } catch (\Throwable $e) {
            Log::warning('Audit log error on forgotPassword: ' . $e->getMessage());
        }

        return response()->json([
            'message' => "A 6-digit verification code has been sent to {$user->email} (valid for 15 minutes).",
        ]);
    }

    /**
     * Step 2 of Web Forgot Password: Verify 6-digit OTP, reset password, and kill all active sessions.
     */
    public function resetPassword(Request $request)
    {
        $validated = $request->validate([
            'email' => 'required|email',
            'code' => 'required|string|size:6',
            'password' => 'required|string|min:6|confirmed',
        ]);

        $email = strtolower(trim($validated['email']));
        $record = DB::table('password_reset_tokens')->where('email', $email)->first();

        if (!$record) {
            return response()->json([
                'message' => 'Invalid or expired verification code. Please request a new code.',
            ], 422);
        }

        $createdAt = Carbon::parse($record->created_at);
        if ($createdAt->lt(now()->subMinutes(15))) {
            DB::table('password_reset_tokens')->where('email', $email)->delete();
            return response()->json([
                'message' => 'This verification code has expired (15-minute limit). Please request a new code.',
            ], 422);
        }

        if (!Hash::check(trim($validated['code']), $record->token)) {
            return response()->json([
                'message' => 'The 6-digit verification code is incorrect.',
            ], 422);
        }

        $user = User::whereRaw('LOWER(email) = ?', [$email])->first();
        if (!$user || $user->status !== 'active') {
            return response()->json([
                'message' => 'This account is inactive or unavailable.',
            ], 422);
        }

        $user->forceFill([
            'password' => Hash::make($validated['password']),
            'must_change_password' => false,
            'password_changed_at' => now(),
        ])->save();

        // Revoke ALL active tokens across all devices immediately
        $user->tokens()->delete();

        // Clear reset token & login lockout
        DB::table('password_reset_tokens')->where('email', $email)->delete();
        RateLimiter::clear('login:' . $email . '|' . $request->ip());

        try {
            $log = SystemLog::create([
                'user_id' => $user->user_id,
                'action' => 'Password Reset via Email (All Sessions Revoked)',
            ]);
            \App\Events\UserActivityLogged::dispatch($log);
        } catch (\Throwable $e) {
            Log::warning('Audit log error on resetPassword: ' . $e->getMessage());
        }

        $this->sendSecurityAlertEmail(
            $user,
            'Security Notice: Your Password Was Reset',
            'Your HJY Trucking password was successfully reset via Gmail verification. All previously active sessions have been signed out automatically.'
        );

        return response()->json([
            'message' => 'Password reset successful! All previous sessions were signed out. You can now log in with your new password.',
        ]);
    }

    /**
     * Seeder-Free Deployment Check: Returns true ONLY when 0 active Admin accounts exist.
     */
    public function setupStatus()
    {
        $adminRoleIds = Role::whereRaw('LOWER(role_name) LIKE ?', ['%admin%'])->pluck('role_id')->all();
        if (empty($adminRoleIds)) {
            $adminRoleIds = [1, 2];
        }

        $hasActiveAdmin = User::whereIn('role_id', $adminRoleIds)
            ->where('status', 'active')
            ->exists();

        return response()->json([
            'needs_initial_admin' => !$hasActiveAdmin,
        ]);
    }

    /**
     * Seeder-Free First-Time Deployment Bootstrap: Creates the very first Admin account.
     * Permanently locks itself (403) once any active Admin exists in the database.
     */
    public function setupInitialAdmin(Request $request)
    {
        $adminRole = Role::whereRaw('LOWER(role_name) = ?', ['admin'])->first()
            ?: Role::whereRaw('LOWER(role_name) LIKE ?', ['%admin%'])->first();

        if (!$adminRole) {
            $adminRole = Role::create(['role_name' => 'Admin']);
        }

        $adminRoleIds = Role::whereRaw('LOWER(role_name) LIKE ?', ['%admin%'])->pluck('role_id')->all();
        $hasActiveAdmin = User::whereIn('role_id', $adminRoleIds)->where('status', 'active')->exists();

        if ($hasActiveAdmin) {
            return response()->json([
                'message' => 'Initial Admin setup is permanently locked because an Admin account already exists.',
            ], 403);
        }

        $validated = $request->validate([
            'full_name' => 'required|string|max:100',
            'email' => 'required|email|unique:users,email',
            'phone' => ['required', 'string', 'regex:/^09\d{9}$/'],
            'password' => 'nullable|string|min:6|confirmed',
        ]);

        $autoGenerated = empty($validated['password']);
        $plainPassword = $autoGenerated
            ? 'HJY@' . random_int(100000, 999999)
            : $validated['password'];

        $admin = User::create([
            'role_id' => $adminRole->role_id,
            'full_name' => trim($validated['full_name']),
            'email' => strtolower(trim($validated['email'])),
            'phone' => trim($validated['phone']),
            'password' => Hash::make($plainPassword),
            'must_change_password' => $autoGenerated,
            'password_changed_at' => now(),
            'status' => 'active',
        ]);

        try {
            $this->sendSecurityAlertEmail(
                $admin,
                'HJY Trucking Services - Primary Administrator Account Created',
                $autoGenerated
                    ? "Your primary Administrator account has been initialized.<br><br><strong>Login Email:</strong> " . e($admin->email) . "<br><strong>Temporary Password:</strong> <code>" . e($plainPassword) . "</code><br><br>You will be required to set a permanent password on your first sign-in."
                    : "Your primary Administrator account (<strong>" . e($admin->email) . "</strong>) has been initialized and is ready to sign in. Initial setup is now permanently locked."
            );
        } catch (\Throwable $e) {
            Log::warning('Initial admin welcome email failed: ' . $e->getMessage());
        }

        try {
            SystemLog::create([
                'user_id' => $admin->user_id,
                'action' => 'Initialized Primary Admin Account (First-Time Setup)',
            ]);
        } catch (\Throwable $e) {
            // ignore
        }

        return response()->json([
            'message' => $autoGenerated
                ? "Primary Admin account created! Temporary login credentials were emailed to {$admin->email}."
                : "Primary Admin account created for {$admin->email}! You can now sign in.",
            'user' => $admin->load('role'),
        ], 201);
    }

    private function maskEmail(string $email): string
    {
        $parts = explode('@', trim($email));
        if (count($parts) !== 2) {
            return $email;
        }
        [$local, $domain] = $parts;
        $len = strlen($local);
        if ($len <= 2) {
            return substr($local, 0, 1) . '***@' . $domain;
        }
        return substr($local, 0, 2) . str_repeat('*', min(5, max(2, $len - 3))) . substr($local, -1) . '@' . $domain;
    }

    private function sendTwoFactorCodeEmail(User $user, string $code): void
    {
        $name = e($user->full_name ?: 'User');
        $email = e($user->email);
        $safeCode = e($code);

        Mail::send([], [], function ($message) use ($user, $name, $email, $safeCode) {
            $message->to($user->email)
                ->subject('HJY Trucking Services - Your 2FA Sign-In Verification Code')
                ->html("
                    <div style='font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 30px 24px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff;'>
                        <div style='text-align: center; margin-bottom: 22px; padding-bottom: 14px; border-bottom: 2px solid #b91c1c;'>
                            <h2 style='color: #b91c1c; margin: 0; font-size: 21px; font-weight: 800;'>HJY TRUCKING SERVICES</h2>
                            <p style='color: #64748b; font-size: 12.5px; margin: 4px 0 0; font-weight: 600;'>TWO-FACTOR AUTHENTICATION (2FA)</p>
                        </div>
                        <p style='color: #1e293b; font-size: 15px;'>Hello <strong>{$name}</strong>,</p>
                        <p style='color: #334155; font-size: 14px; line-height: 1.6;'>
                            A sign-in attempt was just made for your HJY Trucking account (<strong>{$email}</strong>). Enter the 6-digit verification code below to complete your sign-in:
                        </p>
                        <div style='text-align: center; margin: 22px 0;'>
                            <div style='display: inline-block; background: #eff6ff; border: 2px solid #93c5fd; border-radius: 10px; padding: 14px 28px; font-family: monospace; font-size: 30px; font-weight: 800; letter-spacing: 8px; color: #1d4ed8;'>
                                {$safeCode}
                            </div>
                        </div>
                        <p style='color: #475569; font-size: 13px; line-height: 1.6;'>
                            This code expires in <strong>10 minutes</strong>. Never share this verification code with anyone.
                        </p>
                        <div style='background: #fffbeb; border-left: 4px solid #d97706; padding: 12px 14px; border-radius: 6px; margin-top: 16px; font-size: 12.5px; color: #92400e;'>
                            <strong>Wasn't you?</strong> Someone may know your password. Do not enter this code and reset your password immediately.
                        </div>
                    </div>
                ");
        });
    }

    private function sendPasswordResetCodeEmail(User $user, string $code): void
    {
        $name = e($user->full_name ?: 'User');
        $email = e($user->email);
        $safeCode = e($code);

        Mail::send([], [], function ($message) use ($user, $name, $email, $safeCode) {
            $message->to($user->email)
                ->subject('HJY Trucking Services - Password Reset Verification Code')
                ->html("
                    <div style='font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 30px 24px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff;'>
                        <div style='text-align: center; margin-bottom: 22px; padding-bottom: 14px; border-bottom: 2px solid #b91c1c;'>
                            <h2 style='color: #b91c1c; margin: 0; font-size: 21px; font-weight: 800;'>HJY TRUCKING SERVICES</h2>
                            <p style='color: #64748b; font-size: 12.5px; margin: 4px 0 0; font-weight: 600;'>PASSWORD RESET VERIFICATION</p>
                        </div>
                        <p style='color: #1e293b; font-size: 15px;'>Hello <strong>{$name}</strong>,</p>
                        <p style='color: #334155; font-size: 14px; line-height: 1.6;'>
                            We received a request to reset the password for your HJY Trucking account (<strong>{$email}</strong>). Enter the 6-digit verification code below on the web login screen:
                        </p>
                        <div style='text-align: center; margin: 22px 0;'>
                            <div style='display: inline-block; background: #fef2f2; border: 2px solid #fca5a5; border-radius: 10px; padding: 14px 28px; font-family: monospace; font-size: 30px; font-weight: 800; letter-spacing: 8px; color: #b91c1c;'>
                                {$safeCode}
                            </div>
                        </div>
                        <p style='color: #475569; font-size: 13px; line-height: 1.6;'>
                            This code expires in <strong>15 minutes</strong>. Once reset, all active sessions on other devices will automatically be signed out for your security.
                        </p>
                        <div style='background: #fffbeb; border-left: 4px solid #d97706; padding: 12px 14px; border-radius: 6px; margin-top: 16px; font-size: 12.5px; color: #92400e;'>
                            <strong>Didn't request this?</strong> Ignore this email or notify your administrator — your current password will remain unchanged.
                        </div>
                    </div>
                ");
        });
    }

    public static function sendSecurityAlertEmail(User $user, string $subject, string $bodyHtml): void
    {
        if (empty($user->email)) {
            return;
        }
        try {
            $name = e($user->full_name ?: 'User');
            Mail::send([], [], function ($message) use ($user, $name, $subject, $bodyHtml) {
                $message->to($user->email)
                    ->subject($subject)
                    ->html("
                        <div style='font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 28px 24px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff;'>
                            <div style='text-align: center; margin-bottom: 20px; padding-bottom: 14px; border-bottom: 2px solid #b91c1c;'>
                                <h2 style='color: #b91c1c; margin: 0; font-size: 20px; font-weight: 800;'>HJY TRUCKING SERVICES</h2>
                                <p style='color: #64748b; font-size: 12px; margin: 4px 0 0; font-weight: 600;'>ACCOUNT SECURITY NOTIFICATION</p>
                            </div>
                            <p style='color: #1e293b; font-size: 14.5px;'>Hello <strong>{$name}</strong>,</p>
                            <p style='color: #334155; font-size: 14px; line-height: 1.6;'>{$bodyHtml}</p>
                            <hr style='border: none; border-top: 1px solid #e2e8f0; margin: 22px 0;'>
                            <p style='color: #94a3b8; font-size: 11.5px; text-align: center; margin: 0;'>Timestamp: " . now()->format('M d, Y h:i A') . " &bull; HJY Trucking Security System</p>
                        </div>
                    ");
            });
        } catch (\Throwable $e) {
            Log::warning('Security alert email failed: ' . $e->getMessage());
        }
    }
}

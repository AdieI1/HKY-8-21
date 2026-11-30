<?php

namespace App\Http\Controllers;

use App\Models\Role;
use App\Models\SystemLog;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\RateLimiter;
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

        $token = $user->createToken('auth_token')->plainTextToken;

        $user->load(['role', 'driver']);

        // Automatically record login system log
        $loginLog = SystemLog::create([
            'user_id' => $user->user_id,
            'action' => 'Logged In',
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

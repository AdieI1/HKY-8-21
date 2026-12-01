<?php

namespace App\Http\Controllers;

use App\Models\AppNotification;
use App\Models\Role;
use App\Models\SystemLog;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Storage;

class UserController extends Controller
{
    private function isAdminUser(?User $user): bool
    {
        if (!$user) {
            return false;
        }
        $user->loadMissing('role');
        $roleName = strtolower((string) ($user->role?->role_name ?? ''));
        return str_contains($roleName, 'admin') || in_array((int) $user->role_id, [1, 2], true);
    }

    private function isAdminRoleId($roleId): bool
    {
        $role = Role::find($roleId);
        if ($role) {
            return str_contains(strtolower((string) $role->role_name), 'admin');
        }
        return in_array((int) $roleId, [1, 2], true);
    }

    private function countActiveAdmins(?int $excludeUserId = null): int
    {
        $adminRoleIds = Role::whereRaw('LOWER(role_name) LIKE ?', ['%admin%'])->pluck('role_id')->all();
        if (empty($adminRoleIds)) {
            $adminRoleIds = [1, 2];
        }
        $query = User::whereIn('role_id', $adminRoleIds)->where('status', 'active');
        if ($excludeUserId !== null) {
            $query->where('user_id', '!=', $excludeUserId);
        }
        return $query->count();
    }

    public function index()
    {
        return User::with('role')->get();
    }

    public function store(Request $request)
    {
        // Support split name (first_name, middle_name, last_name) or full_name
        if (!$request->filled('full_name') && $request->filled('first_name')) {
            $middlePart = $request->filled('middle_name') ? trim($request->middle_name) . ' ' : '';
            $fullName = trim($request->first_name . ' ' . $middlePart . $request->last_name);
            $request->merge(['full_name' => $fullName]);
        }

        $actor = $request->user();
        $creatingAdmin = $this->isAdminRoleId($request->input('role_id'));

        if ($creatingAdmin) {
            if (!$this->isAdminUser($actor)) {
                return response()->json([
                    'message' => 'Only an Administrator can create another Admin account.',
                ], 403);
            }
            $confirmPassword = (string) $request->input('admin_confirm_password', '');
            if ($confirmPassword === '' || !Hash::check($confirmPassword, $actor->password)) {
                return response()->json([
                    'message' => 'Please enter your current Admin password to authorize creating a new Admin account.',
                    'errors' => [
                        'admin_confirm_password' => ['Incorrect or missing Admin confirmation password.'],
                    ],
                ], 422);
            }
        }

        $govRule = $creatingAdmin ? 'nullable|string|max:50' : 'required|string|max:50';
        $taxRule = $creatingAdmin ? 'nullable|string|max:100' : 'required|string|max:100';

        $request->validate([
            'role_id' => 'required|exists:roles,role_id',
            'full_name' => 'required|string|max:100',
            'email' => 'required|email|unique:users,email',
            'phone' => ['required', 'string', 'regex:/^09\d{9}$/'],
            'status' => 'nullable|in:active,inactive,blocked',
            'sss_number' => $govRule,
            'philhealth_number' => $govRule,
            'pagibig_number' => $govRule,
            'deductible_taxes' => $taxRule,
            'password' => 'nullable|min:6',
        ]);

        $photoPath = null;
        if ($request->hasFile('photo')) {
            $photoPath = $this->storeProfilePhoto($request->file('photo'));
        } elseif ($request->hasFile('profile_photo')) {
            $photoPath = $this->storeProfilePhoto($request->file('profile_photo'));
        } elseif ($request->filled('photo')) {
            $photoPath = $this->storeProfilePhoto($request->input('photo'));
        } elseif ($request->filled('profile_photo')) {
            $photoPath = $this->storeProfilePhoto($request->input('profile_photo'));
        }

        // Generate cryptographically secure temporary password if not provided
        $tempPassword = $request->filled('password')
            ? $request->password
            : 'HJY@' . random_int(100000, 999999);

        $user = User::create([
            'role_id' => $request->role_id,
            'full_name' => $request->full_name,
            'email' => strtolower(trim($request->email)),
            'phone' => $request->phone,
            'sss_number' => $request->sss_number,
            'philhealth_number' => $request->philhealth_number,
            'pagibig_number' => $request->pagibig_number,
            'deductible_taxes' => $request->deductible_taxes,
            'profile_photo_path' => $photoPath,
            'password' => Hash::make($tempPassword),
            'must_change_password' => true,
            'password_changed_at' => now(),
            'status' => $request->status ?? 'active',
        ]);

        $user->load('role');

        // Send email with credentials to Admin / Staff via Gmail (OWASP Zero-Knowledge Delivery)
        try {
            if (!empty($user->email)) {
                $this->sendAccountWelcomeEmail($user, $tempPassword, $creatingAdmin);
            }
        } catch (\Throwable $emailErr) {
            Log::error('Failed to send account welcome credentials email: ' . $emailErr->getMessage());
        }

        $roleLabel = $creatingAdmin ? 'Admin' : 'Staff';
        $accountName = $user->full_name ?: $roleLabel;
        AppNotification::notify('staff', "New {$roleLabel} Added", "{$roleLabel} account for {$accountName} ({$user->email}) has been created and credentials emailed.", '/overview');

        if ($actor) {
            try {
                $log = SystemLog::create([
                    'user_id' => $actor->user_id,
                    'action' => "Created {$roleLabel} Account ({$user->email})",
                ]);
                \App\Events\UserActivityLogged::dispatch($log);
            } catch (\Throwable $e) {
                // ignore
            }
        }

        return $user;
    }

    public function show(User $user)
    {
        return $user->load('role');
    }

    public function update(Request $request, User $user)
    {
        $actor = $request->user();
        $targetIsAdmin = $this->isAdminUser($user);
        $actorIsAdmin = $this->isAdminUser($actor);

        // Protect Admin accounts from modification by non-Admins
        if ($targetIsAdmin && $actor && !$actorIsAdmin && $actor->user_id !== $user->user_id) {
            return response()->json([
                'message' => 'Only an Administrator can modify an Admin account.',
            ], 403);
        }

        $requestedStatus = $request->input('status');
        $isDeactivating = $requestedStatus && in_array($requestedStatus, ['inactive', 'blocked'], true) && $user->status === 'active';

        if ($isDeactivating) {
            if ($actor && (int) $actor->user_id === (int) $user->user_id) {
                return response()->json([
                    'message' => 'You cannot deactivate your own account.',
                ], 422);
            }

            if ($targetIsAdmin) {
                if ($this->countActiveAdmins($user->user_id) < 1) {
                    return response()->json([
                        'message' => 'Cannot deactivate the last remaining active Admin account.',
                    ], 422);
                }

                $confirmPassword = (string) $request->input('admin_confirm_password', '');
                if ($actor && ($confirmPassword === '' || !Hash::check($confirmPassword, $actor->password))) {
                    return response()->json([
                        'message' => 'Please enter your current Admin password to authorize deactivating an Admin account.',
                        'errors' => [
                            'admin_confirm_password' => ['Incorrect or missing Admin confirmation password.'],
                        ],
                    ], 422);
                }
            }
        }

        $request->validate([
            'full_name' => 'sometimes|required|string|max:100',
            'email' => 'sometimes|required|email|unique:users,email,' . $user->user_id . ',user_id',
            'phone' => ['nullable', 'string', 'regex:/^09\d{9}$/'],
            'username' => 'nullable|string|max:50|unique:users,username,' . $user->user_id . ',user_id',
            'gender' => 'nullable|string|max:20',
            'date_of_birth' => [
                'nullable',
                'string',
                'max:30',
                function ($attribute, $value, $fail) {
                    if (!empty($value)) {
                        $timestamp = strtotime($value);
                        if ($timestamp !== false && $timestamp > time()) {
                            $fail('The date of birth cannot be a future date.');
                        }
                    }
                },
            ],
            'status' => 'nullable|in:active,inactive,blocked',
            'sss_number' => 'nullable|string|max:50',
            'philhealth_number' => 'nullable|string|max:50',
            'pagibig_number' => 'nullable|string|max:50',
            'deductible_taxes' => 'nullable|string|max:100',
            'photo' => 'nullable',
            'profile_photo' => 'nullable',
            'password' => 'nullable|min:6',
        ]);

        $data = $request->except(['password', 'photo', 'profile_photo', 'admin_confirm_password', 'resend_credentials', '_method']);
        if (isset($data['email'])) {
            $data['email'] = strtolower(trim($data['email']));
        }

        $newPhotoPath = null;
        if ($request->hasFile('photo')) {
            $newPhotoPath = $this->storeProfilePhoto($request->file('photo'));
        } elseif ($request->hasFile('profile_photo')) {
            $newPhotoPath = $this->storeProfilePhoto($request->file('profile_photo'));
        } elseif ($request->filled('photo') && str_starts_with($request->input('photo'), 'data:')) {
            $newPhotoPath = $this->storeProfilePhoto($request->input('photo'));
        } elseif ($request->filled('profile_photo') && str_starts_with($request->input('profile_photo'), 'data:')) {
            $newPhotoPath = $this->storeProfilePhoto($request->input('profile_photo'));
        }

        if ($newPhotoPath) {
            $old = $user->profile_photo_path;
            $data['profile_photo_path'] = $newPhotoPath;
            if ($old) {
                Storage::disk('public')->delete($old);
            }
        }

        $oldEmail = $user->email;
        $newEmail = $data['email'] ?? null;
        $emailChanged = $newEmail && strtolower(trim($newEmail)) !== strtolower(trim($oldEmail ?? ''));

        $generatedTempPassword = null;
        if (($emailChanged && $user->must_change_password) || $request->boolean('resend_credentials')) {
            $generatedTempPassword = 'HJY@' . random_int(100000, 999999);
            $data['password'] = Hash::make($generatedTempPassword);
            $data['must_change_password'] = true;
        }

        $photoUpdated = !empty($newPhotoPath);
        $phoneUpdated = isset($data['phone']) && $data['phone'] !== $user->phone;

        $user->update($data);

        // CRITICAL SECURITY: Immediately kill ALL active sessions/tokens when an account is deactivated or blocked
        if ($isDeactivating) {
            $user->tokens()->delete();

            if ($actor) {
                try {
                    $log = SystemLog::create([
                        'user_id' => $actor->user_id,
                        'action' => "Deactivated Account & Revoked All Sessions ({$user->email})",
                    ]);
                    \App\Events\UserActivityLogged::dispatch($log);
                } catch (\Throwable $e) {
                    // ignore
                }
            }

            AuthController::sendSecurityAlertEmail(
                $user,
                'Security Alert: Your Account Has Been Deactivated',
                'Your HJY Trucking account has been deactivated by an administrator and all active sessions have been immediately signed out. If you believe this was in error, contact your system administrator.'
            );
        }

        $isDriver = strtolower($user->role?->role_name ?? '') === 'driver' || $user->driver()->exists();
        if ($isDriver && ($photoUpdated || $phoneUpdated)) {
            $driverName = $user->full_name ?: 'Driver';
            $changedItems = [];
            if ($photoUpdated) $changedItems[] = 'profile picture';
            if ($phoneUpdated) $changedItems[] = 'contact number (' . $data['phone'] . ')';

            $changedText = implode(' and ', $changedItems);
            AppNotification::notify(
                'driver',
                'Driver Profile Updated',
                "Driver {$driverName} updated their {$changedText}.",
                '/drivers'
            );
        }

        if (!empty($request->password)) {
            $user->password = Hash::make($request->password);
            $user->save();
            // Revoke all other active sessions on password update
            $currentTokenId = ($actor && $actor->user_id === $user->user_id) ? $actor->currentAccessToken()?->id : null;
            if ($currentTokenId) {
                $user->tokens()->where('id', '!=', $currentTokenId)->delete();
            } else {
                $user->tokens()->delete();
            }
        }

        if ($generatedTempPassword && !empty($user->email)) {
            try {
                $this->sendAccountWelcomeEmail($user->fresh()->load('role'), $generatedTempPassword, $targetIsAdmin);
            } catch (\Throwable $emailErr) {
                Log::error('Failed to send welcome credentials email on update: ' . $emailErr->getMessage());
            }
        }

        return $user->refresh()->load(['role', 'driver']);
    }

    /**
     * Emergency Compromise Response: Force logout all active devices + reset temporary password via Gmail.
     */
    public function forceLogoutAndReset(Request $request, User $user)
    {
        $actor = $request->user();
        if (!$this->isAdminUser($actor)) {
            return response()->json([
                'message' => 'Only an Administrator can force-logout and reset accounts.',
            ], 403);
        }

        $targetIsAdmin = $this->isAdminUser($user);
        if ($targetIsAdmin && (int) $actor->user_id !== (int) $user->user_id) {
            $confirmPassword = (string) $request->input('admin_confirm_password', '');
            if ($confirmPassword === '' || !Hash::check($confirmPassword, $actor->password)) {
                return response()->json([
                    'message' => 'Please enter your current Admin password to force-reset another Admin account.',
                    'errors' => [
                        'admin_confirm_password' => ['Incorrect or missing Admin confirmation password.'],
                    ],
                ], 422);
            }
        }

        // 1. Immediately revoke ALL active Sanctum sessions across every browser/device
        $revokedCount = $user->tokens()->delete();

        // 2. Rotate password to a fresh temporary password & force change on next login
        $tempPassword = 'HJY@' . random_int(100000, 999999);
        $user->forceFill([
            'password' => Hash::make($tempPassword),
            'must_change_password' => true,
        ])->save();

        // 3. Audit log
        try {
            $log = SystemLog::create([
                'user_id' => $actor->user_id,
                'action' => "Emergency Force Logout & Password Reset ({$user->email} · {$revokedCount} session(s) killed)",
            ]);
            \App\Events\UserActivityLogged::dispatch($log);
        } catch (\Throwable $e) {
            // ignore
        }

        // 4. Email fresh temporary credentials + security alert via Gmail
        $emailSent = false;
        if (!empty($user->email)) {
            try {
                $this->sendAccountWelcomeEmail($user->fresh()->load('role'), $tempPassword, $targetIsAdmin, true);
                $emailSent = true;
            } catch (\Throwable $e) {
                Log::error('Failed to email force-reset credentials: ' . $e->getMessage());
            }
        }

        return response()->json([
            'message' => $emailSent
                ? "All active sessions ({$revokedCount}) were terminated and a fresh temporary password was emailed to {$user->email}."
                : "All active sessions ({$revokedCount}) were terminated and password was rotated, but email delivery failed.",
            'revoked_sessions' => $revokedCount,
            'email_sent' => $emailSent,
        ]);
    }

    public function resendCredentials(User $user)
    {
        if (empty($user->email)) {
            return response()->json([
                'message' => 'This account does not have a valid email address configured.'
            ], 422);
        }

        $tempPassword = 'HJY@' . random_int(100000, 999999);
        $user->password = Hash::make($tempPassword);
        $user->must_change_password = true;
        $user->save();

        // Revoke old tokens when issuing fresh credentials
        $user->tokens()->delete();

        try {
            $isDriver = strtolower($user->role?->role_name ?? '') === 'driver' || $user->driver()->exists();
            if ($isDriver) {
                app(DriverController::class)->sendDriverWelcomeEmail($user, $tempPassword);
            } else {
                $this->sendAccountWelcomeEmail($user->load('role'), $tempPassword, $this->isAdminUser($user));
            }

            return response()->json([
                'message' => "Login credentials and temporary password successfully sent to {$user->email}."
            ]);
        } catch (\Throwable $emailErr) {
            Log::error('Failed to resend credentials: ' . $emailErr->getMessage());
            return response()->json([
                'message' => 'Temporary password was reset, but email delivery encountered an issue: ' . $emailErr->getMessage(),
                'temp_password' => $tempPassword,
            ], 500);
        }
    }

    public function destroy(User $user)
    {
        $user->tokens()->delete();

        if ($user->profile_photo_path) {
            Storage::disk('public')->delete($user->profile_photo_path);
        }

        $user->delete();

        return response()->json([
            'message' => 'User deleted successfully.'
        ]);
    }

    private function storeProfilePhoto($fileInput): ?string
    {
        if (empty($fileInput)) {
            return null;
        }

        if ($fileInput instanceof \Illuminate\Http\UploadedFile) {
            return $fileInput->store('profile-photos', 'public');
        }

        if (is_string($fileInput) && str_starts_with($fileInput, 'data:')) {
            try {
                if (preg_match('/^data:image\/(\w+);base64,/', $fileInput, $matches)) {
                    $ext = strtolower($matches[1]);
                    if (!in_array($ext, ['jpg', 'jpeg', 'png', 'webp', 'gif'])) {
                        $ext = 'jpg';
                    }
                    $base64Data = substr($fileInput, strpos($fileInput, ',') + 1);
                    $decoded = base64_decode($base64Data);
                    if ($decoded !== false) {
                        $filename = 'profile_' . time() . '_' . \Illuminate\Support\Str::random(8) . '.' . $ext;
                        Storage::disk('public')->put('profile-photos/' . $filename, $decoded);
                        return 'profile-photos/' . $filename;
                    }
                }
            } catch (\Throwable $e) {
                // ignore
            }
        }

        return null;
    }

    private function sendAccountWelcomeEmail(User $user, string $tempPassword, bool $isAdmin = false, bool $isSecurityReset = false): void
    {
        $roleTitle = $isAdmin ? 'Administrator' : 'Staff';
        $accountName = e($user->full_name ?: "{$roleTitle} Member");
        $accountEmail = e($user->email);
        $tempPasswordSafe = e($tempPassword);

        $subject = $isSecurityReset
            ? "HJY Trucking Services - Security Reset & New Temporary Password ({$roleTitle})"
            : "HJY Trucking Services - Your {$roleTitle} Account & Temporary Password";

        $subtitle = $isSecurityReset
            ? 'EMERGENCY SESSION REVOCATION & PASSWORD RESET'
            : strtoupper("{$roleTitle} ONBOARDING & CREDENTIALS");

        $intro = $isSecurityReset
            ? "An administrator has signed out all active devices on your <strong>{$roleTitle}</strong> account as a security precaution and issued a fresh temporary password below."
            : ($isAdmin
                ? "Welcome to the <strong>HJY Trucking Services</strong> leadership team! An official <strong>Administrator</strong> account has been created for you. You now have full administrative access to the <strong>HJY Web Portal</strong> to oversee fleet operations, staff accounts, reports, and system settings."
                : "Welcome to the <strong>HJY Trucking Services</strong> operations team! An official <strong>Staff</strong> account has been created for you by the administrator. You can now sign in to the <strong>HJY Staff Web Portal</strong> and <strong>HJY Staff Mobile App</strong> to manage deliveries, inspect fleet checklists, and oversee daily logistics operations.");

        Mail::send([], [], function ($message) use ($user, $subject, $subtitle, $intro, $accountName, $accountEmail, $tempPasswordSafe, $roleTitle) {
            $message->to($user->email)
                ->subject($subject)
                ->html("
                    <div style='font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; padding: 32px 24px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff; box-shadow: 0 4px 12px rgba(0,0,0,0.05);'>
                        <div style='text-align: center; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 2px solid #b91c1c;'>
                            <h2 style='color: #b91c1c; margin: 0; font-size: 22px; font-weight: 800; letter-spacing: 0.5px;'>HJY TRUCKING SERVICES</h2>
                            <p style='color: #64748b; font-size: 13px; margin: 4px 0 0; font-weight: 600;'>{$subtitle}</p>
                        </div>
                        <p style='color: #1e293b; font-size: 15px; margin-bottom: 12px;'>Hello <strong>{$accountName}</strong>,</p>
                        <p style='color: #334155; font-size: 14px; line-height: 1.6; margin-bottom: 20px;'>{$intro}</p>
                        <div style='background-color: #f8fafc; border: 1.5px solid #e2e8f0; border-radius: 10px; padding: 18px 20px; margin-bottom: 20px;'>
                            <h4 style='color: #0f172a; margin: 0 0 12px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 1px solid #cbd5e1; padding-bottom: 8px;'>Your Login Credentials ({$roleTitle})</h4>
                            <p style='margin: 8px 0; color: #475569; font-size: 14px;'><strong>Account Role:</strong> <span style='color: #b91c1c; font-weight: 700;'>{$roleTitle}</span></p>
                            <p style='margin: 8px 0; color: #475569; font-size: 14px;'><strong>Login Email:</strong> <span style='color: #0f172a; font-weight: 600;'>{$accountEmail}</span></p>
                            <p style='margin: 8px 0; color: #475569; font-size: 14px;'><strong>Temporary Password:</strong> <code style='background: #fee2e2; border: 1px solid #fca5a5; padding: 4px 10px; border-radius: 5px; font-family: monospace; font-size: 15px; font-weight: 800; color: #b91c1c; letter-spacing: 0.5px;'>{$tempPasswordSafe}</code></p>
                        </div>
                        <div style='background-color: #eff6ff; border-left: 4px solid #3b82f6; padding: 14px 18px; border-radius: 6px; margin-bottom: 24px;'>
                            <h5 style='margin: 0 0 6px; color: #1e40af; font-size: 13.5px; font-weight: 700;'>Mandatory Security Setup (OWASP Standard):</h5>
                            <p style='color: #1e3a8a; font-size: 13px; line-height: 1.5; margin: 0;'>
                                This temporary password is for one-time sign-in only. You will be required to <strong>choose a new permanent password</strong> immediately upon signing in.
                            </p>
                        </div>
                        <hr style='border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;'>
                        <p style='color: #94a3b8; font-size: 12px; margin: 0; line-height: 1.5; text-align: center;'>HJY Trucking Services &bull; Cagayan de Oro City, Mindanao, Philippines<br>This is an automated security notification. Please do not reply directly.</p>
                    </div>
                ");
        });
    }
}

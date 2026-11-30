<?php

namespace App\Console\Commands;

use App\Http\Controllers\AuthController;
use App\Models\SystemLog;
use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Hash;

class LockCompromisedUser extends Command
{
    protected $signature = 'hky:lock-user
                            {email : Email of the compromised Admin or Staff account}
                            {--reset : Also rotate password to a new temporary password and keep account active}';

    protected $description = 'Emergency incident response: revoke all sessions and lock (or force-reset) a compromised account';

    public function handle(): int
    {
        $email = strtolower(trim((string) $this->argument('email')));
        $user = User::with('role')->whereRaw('LOWER(email) = ?', [$email])->first();

        if (!$user) {
            $this->error("No user found with email {$email}.");
            return self::FAILURE;
        }

        $revoked = $user->tokens()->delete();

        if ($this->option('reset')) {
            $tempPassword = 'HJY@' . random_int(100000, 999999);
            $user->forceFill([
                'password' => Hash::make($tempPassword),
                'must_change_password' => true,
            ])->save();

            AuthController::sendSecurityAlertEmail(
                $user,
                'Emergency Security Reset - HJY Trucking Services',
                "All active sessions on your account were terminated via server emergency response and your password was reset.<br><br><strong>Temporary Password:</strong> <code>" . e($tempPassword) . "</code>"
            );

            try {
                SystemLog::create([
                    'user_id' => $user->user_id,
                    'action' => "CLI Emergency Reset ({$revoked} sessions revoked)",
                ]);
            } catch (\Throwable $e) {
                // ignore
            }

            $this->info("Account {$user->email} sessions revoked ({$revoked}) and temporary password rotated to: {$tempPassword}");
            return self::SUCCESS;
        }

        $user->forceFill(['status' => 'inactive'])->save();

        AuthController::sendSecurityAlertEmail(
            $user,
            'Emergency Account Lock - HJY Trucking Services',
            'Your account has been immediately locked and all active sessions have been terminated by the server administrator.'
        );

        try {
            SystemLog::create([
                'user_id' => $user->user_id,
                'action' => "CLI Emergency Lock ({$revoked} sessions revoked)",
            ]);
        } catch (\Throwable $e) {
            // ignore
        }

        $this->warn("Account {$user->email} LOCKED (status=inactive) and {$revoked} active session token(s) immediately revoked.");
        return self::SUCCESS;
    }
}

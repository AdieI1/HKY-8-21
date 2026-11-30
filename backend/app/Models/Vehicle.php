<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Vehicle extends Model
{
    protected $primaryKey = 'vehicle_id';

    protected $fillable = [
        'plate_number',
        'vehicle_name',
        'engine_number',
        'chassis_number',
        'brand',
        'model',
        'trim_type',
        'year_model',
        'vehicle_type',
        'classification',
        'vehicle_category',
        'body_type',
        'piston_displacement',
        'color',
        'capacity',
        'gross_weight',
        'net_weight',
        'passenger_capacity',
        'mileage',
        'odometer_reading',
        'fuel_level',
        'fuel_type',
        'condition',
        'ownership_type',
        'registered_owner_name',
        'acquisition_date',
        'ownership_document_file',
        'registration_valid_from',
        'registration_valid_until',
        'last_maintenance_date',
        'next_maintenance_date',
        'photo',
        'status',
        'insurance_provider',
        'insurance_policy_number',
        'insurance_coverage_type',
        'insurance_valid_from',
        'insurance_valid_until',
        'insurance_policy_file',
        'tpl_provider',
        'tpl_policy_number',
        'tpl_valid_from',
        'tpl_valid_until',
        'tpl_document_file',
        'pto_permit_number',
        'pto_issued_date',
        'pto_expiry_date',
        'pto_document_file',
        'ppa_permit_number',
        'ppa_issued_date',
        'ppa_expiry_date',
        'ppa_document_file',
        'or_number',
        'cr_number',
        'registration_date',
        'expiration_date',
        'official_receipt_file',
        'certificate_of_registration_file',
        'emission_certificate_file',
        'emission_date',
        'emission_expiry_date',
    ];

    protected $appends = [
        'photo_url',
        'official_receipt_url',
        'certificate_of_registration_url',
        'insurance_policy_url',
        'emission_certificate_url',
        'ownership_document_url',
        'tpl_document_url',
        'pto_document_url',
        'ppa_document_url',
        'maintenance_health',
        'compliance_alerts',
    ];

    protected static ?array $cachedDecommissionThresholds = null;

    protected static function getDecommissionThresholds(): array
    {
        if (self::$cachedDecommissionThresholds !== null) {
            return self::$cachedDecommissionThresholds;
        }
        try {
            $settings = SystemSetting::getSettings();
            $cfg = is_array($settings->system_config['vehicle_decommission'] ?? null)
                ? $settings->system_config['vehicle_decommission']
                : [];
            self::$cachedDecommissionThresholds = [
                'max_maintenance_spend' => max(1000, (float) ($cfg['max_maintenance_spend'] ?? 50000)),
                'max_maintenance_count' => max(1, (int) ($cfg['max_maintenance_count'] ?? 5)),
                'max_breakdown_count' => max(1, (int) ($cfg['max_breakdown_count'] ?? 3)),
            ];
        } catch (\Throwable $e) {
            self::$cachedDecommissionThresholds = [
                'max_maintenance_spend' => 50000.0,
                'max_maintenance_count' => 5,
                'max_breakdown_count' => 3,
            ];
        }
        return self::$cachedDecommissionThresholds;
    }

    public static function clearThresholdCache(): void
    {
        self::$cachedDecommissionThresholds = null;
    }

    /**
     * Tracks cumulative maintenance count, total spend, and breakdown frequency,
     * and flags the vehicle for decommissioning when thresholds are exceeded.
     */
    public function getMaintenanceHealthAttribute(): array
    {
        $thresholds = self::getDecommissionThresholds();
        $maxSpend = $thresholds['max_maintenance_spend'];
        $maxMaintCount = $thresholds['max_maintenance_count'];
        $maxBreakdownCount = $thresholds['max_breakdown_count'];

        $maintList = $this->relationLoaded('maintenances')
            ? $this->maintenances
            : $this->maintenances()->get();

        $activeMaint = $maintList->filter(function ($m) {
            return strtolower((string) ($m->status ?? '')) !== 'cancelled';
        });

        $maintCount = $activeMaint->count();
        $totalSpend = (float) $activeMaint->sum(function ($m) {
            return (float) ($m->total_cost ?? $m->maintenance_cost ?? 0);
        });

        // Count breakdown / mechanical / accident incidents linked to this vehicle's deliveries
        $breakdownCount = 0;
        try {
            $deliveryIds = $this->relationLoaded('deliveries')
                ? $this->deliveries->pluck('delivery_id')->filter()->all()
                : $this->deliveries()->pluck('delivery_id')->filter()->all();

            if (!empty($deliveryIds)) {
                $incidents = IncidentReport::whereIn('delivery_id', $deliveryIds)->get();
                $breakdownTypes = [
                    'vehicle_breakdown',
                    'vehicle_problem',
                    'engine_trouble',
                    'engine_problem',
                    'brake_problem',
                    'accident',
                ];
                foreach ($incidents as $inc) {
                    $types = is_array($inc->incident_types) && !empty($inc->incident_types)
                        ? $inc->incident_types
                        : [$inc->incident_type];
                    $normalized = array_map(fn ($t) => strtolower((string) $t), $types);
                    $isMechanical = count(array_intersect($normalized, $breakdownTypes)) > 0
                        || in_array(strtolower((string) $inc->severity), ['high', 'severe'], true);
                    if ($isMechanical) {
                        $breakdownCount++;
                    }
                }
            }
        } catch (\Throwable $e) {
            $breakdownCount = 0;
        }

        $reasons = [];
        if ($totalSpend >= $maxSpend) {
            $reasons[] = 'High cumulative maintenance spend (₱' . number_format($totalSpend, 2) . ' ≥ ₱' . number_format($maxSpend, 0) . ' limit)';
        }
        if ($maintCount >= $maxMaintCount) {
            $reasons[] = "Frequent maintenance history ({$maintCount} service records ≥ {$maxMaintCount} limit)";
        }
        if ($breakdownCount >= $maxBreakdownCount) {
            $reasons[] = "Repeated breakdowns/mechanical incidents ({$breakdownCount} incidents ≥ {$maxBreakdownCount} limit)";
        }
        if (empty($reasons) && $totalSpend >= ($maxSpend * 0.6) && $breakdownCount >= max(2, $maxBreakdownCount - 1)) {
            $reasons[] = 'Elevated repair cost (₱' . number_format($totalSpend, 2) . ") combined with {$breakdownCount} breakdowns";
        }

        $recommend = $this->status !== 'decommissioned' && count($reasons) > 0;

        return [
            'maintenance_count' => $maintCount,
            'total_maintenance_spend' => round($totalSpend, 2),
            'breakdown_count' => $breakdownCount,
            'recommend_decommission' => $recommend,
            'decommission_reasons' => $reasons,
            'thresholds' => $thresholds,
        ];
    }

    /**
     * Detects expiring or expired vehicle compliance documents & trucking permits
     * (1-month reminder: 8–30 days, 1-week urgent reminder: 1–7 days, expired: <= 0 days).
     * Tracks Primary Insurance, TPL Insurance, LTO Registration (OR/CR), Emission,
     * PTO Permit, PPA Permit, and all additional trucking permits.
     */
    public function getComplianceAlertsAttribute(): array
    {
        if ($this->status === 'decommissioned') {
            return [];
        }

        $alerts = [];
        $today = now()->startOfDay();
        $checks = [
            [
                'key' => 'insurance',
                'label' => 'Primary Vehicle Insurance',
                'date' => $this->insurance_valid_until,
            ],
            [
                'key' => 'tpl_insurance',
                'label' => 'TPL Insurance (CTPL)',
                'date' => $this->tpl_valid_until,
            ],
            [
                'key' => 'registration',
                'label' => 'LTO Vehicle Registration (OR/CR)',
                'date' => $this->registration_valid_until ?: $this->expiration_date,
            ],
            [
                'key' => 'emission',
                'label' => 'Emission / PMVIC Certificate',
                'date' => $this->emission_expiry_date,
            ],
            [
                'key' => 'pto_permit',
                'label' => 'PTO Permit (Permit to Operate)',
                'date' => $this->pto_expiry_date,
            ],
            [
                'key' => 'ppa_permit',
                'label' => 'PPA Permit (Port Authority)',
                'date' => $this->ppa_expiry_date,
            ],
        ];

        try {
            $extraPermits = $this->relationLoaded('compliancePermits')
                ? $this->compliancePermits
                : $this->compliancePermits()->get();

            foreach ($extraPermits as $permit) {
                if (in_array(strtolower((string) ($permit->status ?? '')), ['revoked'], true)) {
                    continue;
                }
                if (!empty($permit->expiry_date)) {
                    $label = $permit->permit_name ?: ($permit->permit_category ?: 'Trucking Permit');
                    if (!empty($permit->permit_number)) {
                        $label .= " (#{$permit->permit_number})";
                    }
                    $checks[] = [
                        'key' => 'permit_' . $permit->compliance_permit_id,
                        'label' => $label,
                        'date' => $permit->expiry_date,
                    ];
                }
            }
        } catch (\Throwable $e) {
            // Table may not exist yet before migration runs
        }

        foreach ($checks as $item) {
            if (empty($item['date'])) {
                continue;
            }
            try {
                $expiry = \Carbon\Carbon::parse($item['date'])->startOfDay();
                $daysRemaining = (int) $today->diffInDays($expiry, false);
                if ($daysRemaining <= 30) {
                    $window = $daysRemaining <= 0 ? 'expired' : ($daysRemaining <= 7 ? 'one_week' : 'one_month');
                    $alerts[] = [
                        'key' => $item['key'],
                        'document_label' => $item['label'],
                        'expiry_date' => $expiry->toDateString(),
                        'days_remaining' => $daysRemaining,
                        'window' => $window,
                        'severity' => $window === 'one_month' ? 'warning' : 'critical',
                    ];
                }
            } catch (\Throwable $e) {
                continue;
            }
        }

        return $alerts;
    }

    protected function formatStorageUrl($path)
    {
        if (!$path) {
            return null;
        }
        if (request()) {
            return request()->getSchemeAndHttpHost() . '/storage/' . ltrim($path, '/');
        }
        return url('storage/' . $path);
    }

    public function getPhotoUrlAttribute()
    {
        return $this->formatStorageUrl($this->photo);
    }

    public function getOfficialReceiptUrlAttribute()
    {
        return $this->formatStorageUrl($this->official_receipt_file);
    }

    public function getCertificateOfRegistrationUrlAttribute()
    {
        return $this->formatStorageUrl($this->certificate_of_registration_file);
    }

    public function getInsurancePolicyUrlAttribute()
    {
        return $this->formatStorageUrl($this->insurance_policy_file);
    }

    public function getEmissionCertificateUrlAttribute()
    {
        return $this->formatStorageUrl($this->emission_certificate_file);
    }

    public function getOwnershipDocumentUrlAttribute()
    {
        return $this->formatStorageUrl($this->ownership_document_file);
    }

    public function getTplDocumentUrlAttribute()
    {
        return $this->formatStorageUrl($this->tpl_document_file);
    }

    public function getPtoDocumentUrlAttribute()
    {
        return $this->formatStorageUrl($this->pto_document_file);
    }

    public function getPpaDocumentUrlAttribute()
    {
        return $this->formatStorageUrl($this->ppa_document_file);
    }

    public function getNextMaintenanceDateAttribute($value)
    {
        $today = now()->toDateString();
        if ($this->relationLoaded('maintenances')) {
            $futureScheduled = $this->maintenances->first(function ($m) use ($today) {
                return in_array($m->status, ['Scheduled', 'In Progress', 'Waiting for Part Confirmation']) && $m->maintenance_date > $today;
            });
            if ($futureScheduled) {
                return $futureScheduled->maintenance_date;
            }
        }
        if ($value && $value > $today) {
            return $value;
        }
        return null;
    }

    public function getLastMaintenanceDateAttribute($value)
    {
        $today = now()->toDateString();
        if ($this->relationLoaded('maintenances')) {
            // 1. Explicitly completed maintenance
            $completed = $this->maintenances->first(function ($m) {
                return $m->status === 'Completed';
            });
            if ($completed) {
                return $completed->maintenance_date;
            }
            // 2. Any non-cancelled maintenance whose date has arrived or passed
            $pastMaintenance = $this->maintenances->first(function ($m) use ($today) {
                return !in_array($m->status, ['Cancelled', 'Waiting for Part Confirmation']) && $m->maintenance_date <= $today;
            });
            if ($pastMaintenance) {
                return $pastMaintenance->maintenance_date;
            }
        }
        if ($value && $value <= $today) {
            return $value;
        }
        $rawNext = $this->attributes['next_maintenance_date'] ?? null;
        if ($rawNext && $rawNext <= $today) {
            return $rawNext;
        }
        return $value;
    }

    public function deliveries()
    {
        return $this->hasMany(Delivery::class, 'vehicle_id');
    }

    public function maintenances()
    {
        return $this->hasMany(VehicleMaintenance::class, 'vehicle_id', 'vehicle_id')->orderByDesc('maintenance_date');
    }

    public function partsUsages()
    {
        return $this->hasMany(SparePartUsage::class, 'vehicle_id', 'vehicle_id');
    }

    public function permits()
    {
        return $this->hasMany(Permit::class, 'vehicle_id');
    }

    public function compliancePermits()
    {
        return $this->hasMany(VehicleCompliancePermit::class, 'vehicle_id', 'vehicle_id')
            ->orderByRaw('expiry_date IS NULL, expiry_date ASC');
    }

    public function driverLogs()
    {
        return $this->hasMany(DriverLog::class, 'vehicle_id');
    }
}
<?php

namespace App\Models;

use Carbon\Carbon;
use Illuminate\Database\Eloquent\Model;

class VehicleCompliancePermit extends Model
{
    protected $table = 'vehicle_compliance_permits';
    protected $primaryKey = 'compliance_permit_id';

    protected $fillable = [
        'vehicle_id',
        'permit_category',
        'permit_name',
        'permit_number',
        'issuing_agency',
        'issue_date',
        'expiry_date',
        'status',
        'document_file',
        'notes',
    ];

    protected $appends = [
        'document_url',
        'days_remaining',
        'renewal_status',
    ];

    public function vehicle()
    {
        return $this->belongsTo(Vehicle::class, 'vehicle_id', 'vehicle_id');
    }

    public function getDocumentUrlAttribute()
    {
        if (!$this->document_file) {
            return null;
        }
        if (request()) {
            return request()->getSchemeAndHttpHost() . '/storage/' . ltrim($this->document_file, '/');
        }
        return url('storage/' . $this->document_file);
    }

    public function getDaysRemainingAttribute(): ?int
    {
        if (empty($this->expiry_date)) {
            return null;
        }
        try {
            $today = now()->startOfDay();
            $expiry = Carbon::parse($this->expiry_date)->startOfDay();
            return (int) $today->diffInDays($expiry, false);
        } catch (\Throwable $e) {
            return null;
        }
    }

    public function getRenewalStatusAttribute(): string
    {
        $days = $this->days_remaining;
        if ($days === null) {
            return $this->status ?: 'active';
        }
        if ($days <= 0) {
            return 'expired';
        }
        if ($days <= 7) {
            return 'one_week';
        }
        if ($days <= 30) {
            return 'one_month';
        }
        return 'valid';
    }
}

<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class DeliveryRequest extends Model
{
    protected $primaryKey = 'request_id';

    protected $fillable = [
        'customer_id',
        'item_name',
        'cargo_type',
        'fragility',
        'weight',
        'pickup_address',
        'pickup_lat',
        'pickup_lng',
        'dropoff_address',
        'dropoff_lat',
        'dropoff_lng',
        'receiver_name',
        'receiver_phone',
        'driver_notes',
        'location_photo_path',
        'distance_km',
        'total_price',
        'vip_voucher_amount',
        'vip_voucher_code',
        'payment_term',
        'payment_method',
        'payment_receipt_path',
        'item_permit_path',
        'item_permit_type',
        'bank_name',
        'account_name',
        'account_number',
        'service_type',
        'container_number',
        'seal_number',
        'cancellation_reason',
        'status',
        'approved_by',
        'approved_at',
        'is_scheduled',
        'scheduled_date',
        'scheduled_time_slot',
        'reschedule_proposed_date',
        'reschedule_proposed_time_slot',
        'reschedule_status',
    ];

    protected $casts = [
        'is_scheduled' => 'boolean',
        'vip_voucher_amount' => 'float',
        'scheduled_date' => 'date:Y-m-d',
        'reschedule_proposed_date' => 'date:Y-m-d',
        'approved_at' => 'datetime',
    ];

    protected $appends = [
        'payment_receipt_url',
        'item_permit_url',
        'location_photo_url',
    ];

    public function getLocationPhotoUrlAttribute()
    {
        if (!$this->location_photo_path) {
            return null;
        }
        if (str_starts_with($this->location_photo_path, 'http://') || str_starts_with($this->location_photo_path, 'https://')) {
            return str_replace('/api/storage/', '/storage/', $this->location_photo_path);
        }
        $cleanPath = ltrim(preg_replace('#^/?storage/#', '', $this->location_photo_path), '/');
        if (request()) {
            return request()->getSchemeAndHttpHost() . '/storage/' . $cleanPath;
        }
        $url = url('storage/' . $cleanPath);
        return str_replace('/api/storage/', '/storage/', $url);
    }

    public function getPaymentReceiptUrlAttribute()
    {
        if (!$this->payment_receipt_path) {
            return null;
        }
        return url('storage/' . $this->payment_receipt_path);
    }

    public function getItemPermitUrlAttribute()
    {
        if (!$this->item_permit_path) {
            return null;
        }
        if (str_starts_with($this->item_permit_path, 'http://') || str_starts_with($this->item_permit_path, 'https://')) {
            return str_replace('/api/storage/', '/storage/', $this->item_permit_path);
        }
        $cleanPath = ltrim(preg_replace('#^/?storage/#', '', $this->item_permit_path), '/');
        if (request()) {
            return request()->getSchemeAndHttpHost() . '/storage/' . $cleanPath;
        }
        $url = url('storage/' . $cleanPath);
        return str_replace('/api/storage/', '/storage/', $url);
    }

    public function customer()
    {
        return $this->belongsTo(User::class, 'customer_id');
    }

    public function approver()
    {
        return $this->belongsTo(User::class, 'approved_by');
    }

    public function delivery()
    {
        return $this->hasOne(Delivery::class, 'request_id');
    }
}
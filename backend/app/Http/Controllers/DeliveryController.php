<?php

namespace App\Http\Controllers;

use App\Models\Delivery;
use App\Models\DeliveryChecklist;
use App\Models\Driver;
use App\Models\DeliveryTracking;
use App\Models\AppNotification;
use App\Models\IncidentReport;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

class DeliveryController extends Controller
{
    private const STATUS_ORDER = [
        'assigned',
        'accepted',
        'arrived_pickup',
        'loading_cargo',
        'out_for_delivery',
        'arrived_dropoff',
        'unloading_cargo',
        'returning_to_hq',
        'completed',
    ];

    /*
    |--------------------------------------------------------------------------
    | GET ALL DELIVERIES
    |--------------------------------------------------------------------------
    */

    public function index()
    {
        return Delivery::with([
            'request.customer',
            'driver.user',
            'vehicle',
            'assignedBy.role',
            'permit',
            'tracking' => function ($q) {
                $q->orderBy('tracking_id', 'asc');
            },
            'checklists.inspector',
            'reviews',
            'incidents',
            'strandedDriver.user',
            'strandedVehicle',
            'reliefIncident',
        ])->get();
    }

    /*
    |--------------------------------------------------------------------------
    | CREATE DELIVERY
    |--------------------------------------------------------------------------
    */

    public function store(Request $request)
    {
        $validated = $request->validate([
            'request_id' => 'required|exists:delivery_requests,request_id',
            'driver_id' => 'nullable|exists:drivers,driver_id',
            'vehicle_id' => 'nullable|exists:vehicles,vehicle_id',
            'assigned_by' => 'nullable|exists:users,user_id',
            'permit_id' => 'nullable|exists:permits,permit_id',
            'status' => 'nullable|string',
            'trip_cost' => 'nullable|numeric',
            'receipt_photo' => 'nullable|string',
            'payment_verification' => 'nullable|string',
            'start_time' => 'nullable|date',
            'end_time' => 'nullable|date',
        ]);

        if (empty($validated['status'])) {
            $validated['status'] = 'pending';
        }

        if (empty($validated['payment_verification'])) {
            $validated['payment_verification'] = 'pending';
        }

        if (empty($validated['assigned_by']) && $request->user()) {
            $validated['assigned_by'] = $request->user()->user_id;
        }

        return Delivery::create($validated);
    }

    /*
    |--------------------------------------------------------------------------
    | GET SINGLE DELIVERY
    |--------------------------------------------------------------------------
    */

    public function show(Request $request, Delivery $delivery)
    {
        $driver = Driver::where('user_id', $request->user()->user_id)->first();

        if ($driver && (int) $delivery->driver_id !== (int) $driver->driver_id) {
            return response()->json([
                'message' => 'You are not assigned to this delivery.'
            ], 403);
        }

        return $delivery->load([
            'request.customer',
            'driver.user',
            'vehicle',
            'assignedBy',
            'permit',
            'tracking',
            'checklists.inspector',
            'incidents',
            'strandedDriver.user',
            'strandedVehicle',
            'reliefIncident'
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | UPDATE DELIVERY
    |--------------------------------------------------------------------------
    */

    public function update(Request $request, Delivery $delivery)
    {
        $data = $request->all();

        if ($request->hasFile('area_permit')) {
            $data['area_permit_path'] = $this->storeAreaPermitFile($request->file('area_permit'));
        } elseif ($request->filled('area_permit') && (str_starts_with($request->input('area_permit'), 'data:') || str_starts_with($request->input('area_permit'), 'http'))) {
            $data['area_permit_path'] = $this->storeAreaPermitFile($request->input('area_permit'));
        }

        $delivery->update($data);

        if (($data['status'] ?? null) === 'completed') {
            $this->autoIssueCollectionReceipt($delivery);
        }

        return $delivery
            ->fresh()
            ->load([
                'request.customer',
                'driver.user',
                'vehicle',
                'assignedBy',
                'permit',
                'tracking',
                'checklists.inspector',
                'incidents',
                'strandedDriver.user',
                'strandedVehicle',
                'reliefIncident'
            ]);
    }

    public function uploadAreaPermit(Request $request, Delivery $delivery)
    {
        $permitPath = null;
        if ($request->hasFile('area_permit')) {
            $permitPath = $this->storeAreaPermitFile($request->file('area_permit'));
        } elseif ($request->filled('area_permit')) {
            $permitPath = $this->storeAreaPermitFile($request->input('area_permit'));
        }

        if (!$permitPath) {
            return response()->json(['message' => 'Please provide a valid permit image or document.'], 422);
        }

        $delivery->update([
            'area_permit_path' => $permitPath,
            'area_permit_type' => $request->input('area_permit_type') ?: ($delivery->area_permit_type ?: 'Mindanao Regional Route Clearance'),
            'permit_notes' => $request->input('permit_notes') ?: $delivery->permit_notes,
        ]);

        return response()->json([
            'message' => 'Area delivery permit uploaded successfully.',
            'delivery' => $delivery->fresh()->load(['request.customer', 'driver.user', 'vehicle']),
        ]);
    }

    public function uploadItemPermit(Request $request, Delivery $delivery)
    {
        $permitPath = null;
        if ($request->hasFile('item_permit')) {
            $permitPath = $this->storeAreaPermitFile($request->file('item_permit'), 'permits/items');
        } elseif ($request->filled('item_permit')) {
            $permitPath = $this->storeAreaPermitFile($request->input('item_permit'), 'permits/items');
        }

        if (!$permitPath && !$request->filled('item_permit_type')) {
            return response()->json(['message' => 'Please provide a valid permit image or permit type.'], 422);
        }

        if ($delivery->request) {
            $updateData = [];
            if ($permitPath) {
                $updateData['item_permit_path'] = $permitPath;
            }
            if ($request->filled('item_permit_type')) {
                $updateData['item_permit_type'] = $request->input('item_permit_type');
            }
            $delivery->request->update($updateData);
        }

        return response()->json([
            'message' => 'Item delivery permit updated successfully.',
            'delivery' => $delivery->fresh()->load(['request.customer', 'driver.user', 'vehicle']),
        ]);
    }

    private function storeAreaPermitFile($fileInput, $folder = 'permits/area'): ?string
    {
        if (empty($fileInput)) {
            return null;
        }

        if ($fileInput instanceof \Illuminate\Http\UploadedFile) {
            $ext = strtolower($fileInput->getClientOriginalExtension() ?: 'bin');
            $filename = 'permit_' . time() . '_' . Str::random(8) . '.' . $ext;
            return $fileInput->storeAs($folder, $filename, 'public');
        }

        if (is_string($fileInput) && str_starts_with($fileInput, 'data:')) {
            try {
                if (preg_match('/^data:([^;]+);base64,(.+)$/s', $fileInput, $matches)) {
                    $mime = strtolower(trim($matches[1]));
                    $mimeToExt = [
                        'image/jpeg' => 'jpg',
                        'image/jpg' => 'jpg',
                        'image/png' => 'png',
                        'image/webp' => 'webp',
                        'image/gif' => 'gif',
                        'application/pdf' => 'pdf',
                        'application/msword' => 'doc',
                        'application/vnd.openxmlformats-officedocument.wordprocessingml.document' => 'docx',
                        'application/vnd.ms-excel' => 'xls',
                        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' => 'xlsx',
                        'text/plain' => 'txt',
                    ];
                    $ext = $mimeToExt[$mime] ?? null;
                    if (!$ext && str_contains($mime, '/')) {
                        $sub = preg_replace('/[^a-z0-9]/', '', explode('/', $mime)[1] ?? '');
                        $ext = in_array($sub, ['jpg', 'jpeg', 'png', 'webp', 'gif', 'pdf', 'doc', 'docx', 'txt'], true) ? $sub : 'bin';
                    }
                    $ext = $ext ?: 'bin';

                    $decoded = base64_decode($matches[2]);
                    if ($decoded !== false) {
                        $filename = 'permit_' . time() . '_' . Str::random(8) . '.' . $ext;
                        Storage::disk('public')->put($folder . '/' . $filename, $decoded);
                        return $folder . '/' . $filename;
                    }
                }
            } catch (\Throwable $e) {
                Log::warning('Failed to decode permit file: ' . $e->getMessage());
            }
        }

        if (is_string($fileInput) && !str_starts_with($fileInput, 'data:')) {
            return $fileInput;
        }

        return null;
    }

    /*
    |--------------------------------------------------------------------------
    | DRIVER APP - GET MY DELIVERIES
    |--------------------------------------------------------------------------
    |
    | This is the method that was missing.
    |
    | It finds the logged-in user's Driver record using:
    |
    | users.user_id -> drivers.user_id
    |
    | Then returns only deliveries assigned to that driver.
    |
    */

    public function myDeliveries(Request $request)
    {
        $user = $request->user();

        if (!$user) {
            return response()->json([
                'message' => 'Unauthenticated.'
            ], 401);
        }

        /*
        |--------------------------------------------------------------------------
        | Find driver record belonging to logged-in user
        |--------------------------------------------------------------------------
        */

        $driver = Driver::where('user_id', $user->user_id)->first();

        if (!$driver) {
            return response()->json([
                'message' => 'Driver profile not found for this user.'
            ], 404);
        }

        /*
        |--------------------------------------------------------------------------
        | Get deliveries assigned to this driver
        |--------------------------------------------------------------------------
        */

        $deliveries = Delivery::with([
            'request.customer',
            'driver.user',
            'vehicle',
            'assignedBy',
            'permit',
            'tracking',
            'checklists.inspector',
            'reviews',
            'strandedDriver.user',
            'strandedVehicle',
            'reliefIncident',
        ])
            ->where('driver_id', $driver->driver_id)
            ->where('status', '!=', 'pending')
            ->where(function ($q) {
                $q->whereNull('fuel_issuance_status')
                    ->orWhere('fuel_issuance_status', '!=', 'pending');
            })
            ->orderByDesc('delivery_id')
            ->get();

        return response()->json([
            'data' => $deliveries
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | DRIVER APP - GET MY NOTIFICATIONS
    |--------------------------------------------------------------------------
    */

    public function myNotifications(Request $request)
    {
        $user = $request->user();

        if (!$user) {
            return response()->json([
                'message' => 'Unauthenticated.'
            ], 401);
        }

        $driver = Driver::where('user_id', $user->user_id)->first();

        if (!$driver) {
            return response()->json([
                'message' => 'Driver profile not found for this user.'
            ], 404);
        }

        $deliveries = Delivery::with([
            'request.customer',
            'reviews.customer',
            'checklists.inspector',
        ])
            ->where('driver_id', $driver->driver_id)
            ->where('status', '!=', 'pending')
            ->where(function ($q) {
                $q->whereNull('fuel_issuance_status')
                    ->orWhere('fuel_issuance_status', '!=', 'pending');
            })
            ->orderByDesc('delivery_id')
            ->get();

        $notifications = [];

        foreach ($deliveries as $delivery) {
            $customer = $delivery->request->customer ?? null;
            $customerName = $customer->full_name ?? 'Customer';
            $cargoType = $delivery->request->cargo_type ?? 'Cargo';
            $weight = $delivery->request->weight != null ? $delivery->request->weight . 'kg' : '—';
            $pickup = $delivery->request->pickup_address ?? '—';
            $assignedDate = $delivery->start_time
                ? \Carbon\Carbon::parse($delivery->start_time)->toIso8601String()
                : ($delivery->updated_at
                    ? $delivery->updated_at->toIso8601String()
                    : ($delivery->created_at ? $delivery->created_at->toIso8601String() : now()->toIso8601String()));

            $notifications[] = [
                'id' => 'assignment_' . $delivery->delivery_id,
                'deliveryId' => $delivery->delivery_id,
                'type' => 'New Assignment!',
                'driver' => $customerName,
                'cargo' => $cargoType,
                'weight' => $weight,
                'location' => $pickup,
                'createdAt' => $assignedDate,
                'isRating' => false,
            ];

            $preTripChecklist = $delivery->checklists?->firstWhere('type', 'pre_trip');
            if ($preTripChecklist) {
                $inspectedDate = $preTripChecklist->completed_at
                    ? \Carbon\Carbon::parse($preTripChecklist->completed_at)->toIso8601String()
                    : ($preTripChecklist->created_at
                        ? \Carbon\Carbon::parse($preTripChecklist->created_at)->toIso8601String()
                        : $assignedDate);

                $notifications[] = [
                    'id' => 'pretrip_cleared_' . $delivery->delivery_id,
                    'deliveryId' => $delivery->delivery_id,
                    'type' => 'Pre-Trip Inspection Cleared',
                    'driver' => $customerName,
                    'cargo' => 'Vehicle cleared — ready for navigation',
                    'weight' => $cargoType,
                    'location' => $pickup,
                    'createdAt' => $inspectedDate,
                    'isRating' => false,
                    'isInspectionCleared' => true,
                ];
            }

            if ($delivery->reviews && $delivery->reviews->count() > 0) {
                foreach ($delivery->reviews as $review) {
                    $rating = $review->driver_rating ?? $review->overall_rating ?? 5;
                    $reviewCustomer = $review->customer->full_name ?? $customerName;
                    $comments = $review->comments ?: 'Rated your driver performance';
                    $reviewDate = $review->created_at
                        ? \Carbon\Carbon::parse($review->created_at)->toIso8601String()
                        : $assignedDate;

                    $notifications[] = [
                        'id' => 'review_' . $review->review_id,
                        'deliveryId' => $delivery->delivery_id,
                        'reviewId' => $review->review_id,
                        'type' => 'Customer Rating',
                        'driver' => $reviewCustomer,
                        'cargo' => "Rating: {$rating}/5 Stars",
                        'weight' => $comments,
                        'location' => $pickup,
                        'createdAt' => $reviewDate,
                        'isRating' => true,
                        'rating' => $rating,
                    ];
                }
            }
        }

        usort($notifications, function ($a, $b) {
            return strtotime($b['createdAt']) - strtotime($a['createdAt']);
        });

        return response()->json([
            'data' => $notifications
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | DISPATCH DELIVERY
    |--------------------------------------------------------------------------
    */

    public function dispatch(Request $request, Delivery $delivery)
    {
        $validated = $request->validate([
            'driver_id' => 'required|exists:drivers,driver_id',
            'vehicle_id' => 'required|exists:vehicles,vehicle_id',
            'trip_date' => 'nullable|date',
            'estimated_duration_days' => 'nullable|integer|min:1|max:30',
            'estimated_delivery_date' => 'nullable|date',
            'fuel_issued' => 'nullable|numeric|min:0',
            'fuel_allowance' => 'nullable|numeric|min:0',
            'starting_fuel' => 'nullable|numeric|min:0',
            'fuel_receipt_no' => 'nullable|string|max:100',
            'remarks' => 'nullable|string|max:1000',
            'starting_odometer' => 'nullable|numeric|min:0',
            'odometer_reading' => 'nullable|numeric|min:0',
            'area_permit' => 'nullable',
            'area_permit_type' => 'nullable|string|max:100',
            'permit_notes' => 'nullable|string|max:500',
            'item_permit' => 'nullable',
            'item_permit_type' => 'nullable|string|max:100',
        ]);

        // Guard target driver against assigning off-duty, absent, or on-leave drivers BEFORE touching old driver/transaction
        $targetDriver = Driver::with('user')->find($request->driver_id);
        if ($targetDriver) {
            $targetDriver = $targetDriver->syncLeaveAndDutyStatus();
            $drvName = $targetDriver->user?->full_name ?: 'Driver';
            if ($targetDriver->status !== 'active') {
                return response()->json([
                    'message' => "{$drvName} is currently inactive and cannot be assigned.",
                ], 422);
            }
            if ($targetDriver->availability_status === 'on_leave') {
                return response()->json([
                    'message' => "{$drvName} is currently On Leave and cannot be assigned.",
                ], 422);
            }
            if ($targetDriver->availability_status === 'pending_leave') {
                return response()->json([
                    'message' => "{$drvName} has a pending Sick Leave / Emergency Absence covering today and cannot be assigned until reviewed.",
                ], 422);
            }
            if (in_array($targetDriver->availability_status, ['off_duty', 'offline'], true)) {
                return response()->json([
                    'message' => "{$drvName} is currently Off Duty and cannot be assigned until they clock On Duty.",
                ], 422);
            }
            if ($targetDriver->availability_status === 'busy' && (int) $delivery->driver_id !== (int) $targetDriver->driver_id) {
                return response()->json([
                    'message' => "{$drvName} is currently assigned to another active delivery.",
                ], 422);
            }

            $targetTripDate = $validated['trip_date']
                ?? $delivery->request?->scheduled_date?->toDateString()
                ?? now()->toDateString();
            $hasFutureLeaveConflict = \App\Models\DriverLeave::where('driver_id', $targetDriver->driver_id)
                ->where('status', 'approved')
                ->whereDate('start_date', '<=', $targetTripDate)
                ->whereDate('end_date', '>=', $targetTripDate)
                ->exists();
            if ($hasFutureLeaveConflict) {
                return response()->json([
                    'message' => "{$drvName} has approved leave on {$targetTripDate} and cannot be assigned to that trip date.",
                ], 422);
            }
        }

        $updated = DB::transaction(function () use (
            $request,
            $delivery,
            $validated
        ) {
            $dispatcherUserId = $request->user()?->user_id
                ?? $request->input('assigned_by')
                ?? \App\Models\User::whereHas('role', fn($q) => $q->whereIn('role_name', ['Staff', 'Admin', 'Dispatcher', 'staff', 'admin']))->value('user_id')
                ?? 2;

            /*
            |--------------------------------------------------------------------------
            | If this delivery was previously assigned to another driver,
            | make that driver available again.
            |--------------------------------------------------------------------------
            */

            if (
                $delivery->driver_id &&
                $delivery->driver_id != $request->driver_id
            ) {
                $oldDriver = Driver::find($delivery->driver_id);

                if ($oldDriver) {
                    $oldDriver = $oldDriver->syncLeaveAndDutyStatus();
                    if (!in_array($oldDriver->availability_status, ['on_leave', 'pending_leave', 'off_duty', 'offline'], true)) {
                        $oldDriver->update([
                            'availability_status' => 'available'
                        ]);
                    }
                }
            }

            /*
            |--------------------------------------------------------------------------
            | Check for active breakdown incident / relief assignment
            |--------------------------------------------------------------------------
            */

            $activeIncident = \App\Models\IncidentReport::where('delivery_id', $delivery->delivery_id)
                ->whereNotIn('status', ['resolved', 'relief_dispatched', 'closed'])
                ->latest('reported_at')
                ->first();

            $isReliefAssignment = false;
            $cargoLoaded = false;
            $strandedDriverId = $delivery->stranded_driver_id;
            $strandedVehicleId = $delivery->stranded_vehicle_id;
            $reliefIncidentId = $delivery->relief_incident_id;
            $reliefOriginAddress = null;
            $reliefOriginLat = null;
            $reliefOriginLng = null;

            if ($activeIncident || $delivery->is_relief || ($delivery->vehicle && $delivery->vehicle->status === 'broken')) {
                $isReliefAssignment = true;
                $strandedDriverId = $delivery->driver_id ?: $delivery->stranded_driver_id;
                $strandedVehicleId = $delivery->vehicle_id ?: $delivery->stranded_vehicle_id;

                // Scenario 2: Cargo was already loaded onboard before the breakdown occurred
                // Scenario 1: Cargo was NOT yet loaded (driver was heading to or just arrived at pickup)
                $wasCargoLoaded = in_array($delivery->status, ['loading_cargo', 'out_for_delivery', 'arrived_dropoff', 'unloading_cargo'])
                    || ($delivery->is_relief && $delivery->cargo_loaded);

                $cargoLoaded = $wasCargoLoaded;

                if ($activeIncident) {
                    $reliefIncidentId = $activeIncident->incident_id;

                    if ($wasCargoLoaded) {
                        // Cargo is inside the disabled truck -> Relief truck must navigate to breakdown site for transshipment
                        $reliefOriginAddress = $activeIncident->location_address;
                        $reliefOriginLat = $activeIncident->latitude;
                        $reliefOriginLng = $activeIncident->longitude;
                    } else {
                        // Cargo is not loaded -> Relief truck heads directly to Customer Pickup Address
                        $reliefOriginAddress = null;
                        $reliefOriginLat = null;
                        $reliefOriginLng = null;
                    }

                    $activeIncident->update([
                        'status' => 'resolved',
                        'resolution_action' => 'relief_dispatched',
                        'resolution_notes' => $wasCargoLoaded
                            ? 'Relief vehicle/driver assigned and dispatched to breakdown location for transshipment.'
                            : 'Replacement vehicle/driver assigned and dispatched directly to customer pickup location.',
                        'resolved_at' => now(),
                        'resolved_by' => $dispatcherUserId,
                    ]);
                } else if ($delivery->is_relief && $delivery->cargo_loaded) {
                    $reliefIncidentId = $delivery->relief_incident_id;
                    $reliefOriginAddress = $delivery->relief_origin_address;
                    $reliefOriginLat = $delivery->relief_origin_lat;
                    $reliefOriginLng = $delivery->relief_origin_lng;
                }
            }

            /*
            |--------------------------------------------------------------------------
            | If this delivery previously had another vehicle,
            | make that vehicle available again unless broken.
            |--------------------------------------------------------------------------
            */

            if (
                $delivery->vehicle_id &&
                $delivery->vehicle_id != $request->vehicle_id
            ) {
                $oldVehicle = $delivery->vehicle;

                if ($oldVehicle) {
                    if ($isReliefAssignment || $oldVehicle->status === 'broken') {
                        $oldVehicle->update(['status' => 'broken']);
                    } elseif (!in_array($oldVehicle->status, ['maintenance', 'waiting_part_confirmation', 'broken', 'decommissioned'])) {
                        $oldVehicle->update(['status' => 'available']);
                    }
                }
            }

            /*
            |--------------------------------------------------------------------------
            | Assign delivery
            |--------------------------------------------------------------------------
            */

            $targetVehicle = \App\Models\Vehicle::find($request->vehicle_id);
            if ($targetVehicle) {
                if ($targetVehicle->status === 'waiting_part_confirmation') {
                    DB::rollBack();
                    return response()->json([
                        'message' => 'This vehicle is waiting for maintenance parts confirmation and cannot be assigned to a delivery.',
                    ], 422);
                }
                if (in_array($targetVehicle->status, ['maintenance', 'broken', 'decommissioned'], true)) {
                    DB::rollBack();
                    return response()->json([
                        'message' => "Vehicle [{$targetVehicle->plate_number}] is currently {$targetVehicle->status} and cannot be assigned.",
                    ], 422);
                }
                if ($targetVehicle->status === 'in_use' && (int) $delivery->vehicle_id !== (int) $targetVehicle->vehicle_id) {
                    DB::rollBack();
                    return response()->json([
                        'message' => "Vehicle [{$targetVehicle->plate_number}] is currently assigned to another active delivery.",
                    ], 422);
                }
            }

            $odometer = $validated['starting_odometer']
                ?? $validated['odometer_reading']
                ?? $request->starting_odometer
                ?? $request->odometer_reading
                ?? $targetVehicle?->odometer_reading
                ?? $delivery->starting_odometer;

            $requestedFuelLiters = isset($validated['fuel_issued']) && $validated['fuel_issued'] !== ''
                ? (float) $validated['fuel_issued']
                : 0.0;

            $fuelAllowanceAmount = isset($validated['fuel_allowance']) && $validated['fuel_allowance'] !== ''
                ? round((float) $validated['fuel_allowance'], 2)
                : 0.0;

            $existingVehicleFuel = $targetVehicle?->fuel_level;
            if ($existingVehicleFuel === null && $targetVehicle) {
                $existingVehicleFuel = Delivery::where('vehicle_id', $targetVehicle->vehicle_id)
                    ->where('delivery_id', '!=', $delivery->delivery_id)
                    ->whereNotNull('ending_fuel')
                    ->orderByDesc('end_time')
                    ->orderByDesc('delivery_id')
                    ->value('ending_fuel');
            }

            $startingFuel = $validated['starting_fuel']
                ?? $request->starting_fuel
                ?? ($requestedFuelLiters > 0
                    ? (($existingVehicleFuel !== null ? (float) $existingVehicleFuel : 0.0) + $requestedFuelLiters)
                    : ($existingVehicleFuel ?? $delivery->starting_fuel ?? 0));

            $durationDays = isset($validated['estimated_duration_days']) ? (int) $validated['estimated_duration_days'] : ($delivery->estimated_duration_days ?: 2);
            $estDeliveryDate = $validated['estimated_delivery_date'] ?? null;
            if (!$estDeliveryDate) {
                $estDeliveryDate = now()->addDays($durationDays);
            }

            // Relief reassignment or fresh dispatch with fuel > 0 requires Fuel Inventory confirmation first
            $wasOngoing = !$isReliefAssignment && in_array($delivery->status, ['accepted', 'in_transit', 'out_for_delivery', 'loading_cargo', 'arrived_pickup']);
            $needsFuelConfirmation = !$wasOngoing && $requestedFuelLiters > 0;

            $fuelTank = null;
            if ($needsFuelConfirmation) {
                $vehFuelType = strtolower((string) ($targetVehicle?->fuel_type ?: 'diesel'));
                $fuelTank = \App\Models\FuelInventory::whereRaw('LOWER(fuel_type) LIKE ?', ['%' . $vehFuelType . '%'])
                    ->orderByDesc('current_stock')
                    ->first()
                    ?: \App\Models\FuelInventory::orderByDesc('current_stock')->first();

                if (!$fuelTank) {
                    throw new \RuntimeException('No fuel inventory tank is configured in Fuel Inventory Management.');
                }
            }

            if ($needsFuelConfirmation) {
                $newStatus = 'pending';
            } elseif ($isReliefAssignment) {
                $newStatus = 'assigned';
            } else {
                $newStatus = $wasOngoing ? 'out_for_delivery' : 'assigned';
            }

            $areaPermitPath = $delivery->area_permit_path;
            if ($request->hasFile('area_permit')) {
                $areaPermitPath = $this->storeAreaPermitFile($request->file('area_permit'));
            } elseif ($request->filled('area_permit')) {
                $areaPermitPath = $this->storeAreaPermitFile($request->input('area_permit'));
            }

            $areaPermitType = $validated['area_permit_type'] ?? $delivery->area_permit_type;
            $permitNotes = $validated['permit_notes'] ?? $delivery->permit_notes;

            $delivery->update([
                'driver_id' => $request->driver_id,
                'vehicle_id' => $request->vehicle_id,
                'assigned_by' => $dispatcherUserId,
                'start_time' => $delivery->start_time ?: now(),
                'status' => $newStatus,
                'trip_date' => $validated['trip_date'] ?? ($delivery->trip_date ?: now()->toDateString()),
                'estimated_duration_days' => $durationDays,
                'estimated_delivery_date' => $estDeliveryDate,
                'fuel_issued' => $requestedFuelLiters,
                'fuel_allowance' => $fuelAllowanceAmount,
                'fuel_receipt_no' => $needsFuelConfirmation ? null : ($requestedFuelLiters > 0 ? ($validated['fuel_receipt_no'] ?? $delivery->fuel_receipt_no) : null),
                'fuel_issuance_status' => $needsFuelConfirmation ? 'pending' : ($wasOngoing ? ($delivery->fuel_issuance_status ?: 'confirmed') : 'not_required'),
                'remarks' => $validated['remarks'] ?? null,
                'starting_odometer' => $odometer !== null ? $odometer : $delivery->starting_odometer,
                'starting_fuel' => $startingFuel !== null ? $startingFuel : $delivery->starting_fuel,
                'is_relief' => $isReliefAssignment,
                'cargo_loaded' => $cargoLoaded,
                'relief_origin_address' => $reliefOriginAddress,
                'relief_origin_lat' => $reliefOriginLat,
                'relief_origin_lng' => $reliefOriginLng,
                'stranded_driver_id' => $strandedDriverId,
                'stranded_vehicle_id' => $strandedVehicleId,
                'relief_incident_id' => $reliefIncidentId,
                'area_permit_path' => $areaPermitPath,
                'area_permit_type' => $areaPermitType,
                'permit_notes' => $permitNotes,
            ]);

            if ($needsFuelConfirmation && $fuelTank) {
                $delCodePad = 'DLV' . str_pad((string) $delivery->delivery_id, 4, '0', STR_PAD_LEFT);
                $unitPrice = (float) ($fuelTank->unit_price ?? 0);
                \App\Models\FuelIssuance::updateOrCreate(
                    [
                        'delivery_id' => $delivery->delivery_id,
                        'status' => 'pending',
                    ],
                    [
                        'fuel_id' => $fuelTank->fuel_id,
                        'transaction_type' => 'out',
                        'vehicle_id' => $request->vehicle_id,
                        'driver_id' => $request->driver_id,
                        'issued_by' => $dispatcherUserId,
                        'liters' => $requestedFuelLiters,
                        'unit_price' => $unitPrice,
                        'total_value' => round($requestedFuelLiters * $unitPrice, 2),
                        'purpose' => "Trip Ticket Dispatch ({$delCodePad})",
                        'issued_at' => now(),
                    ]
                );
            } elseif (!$needsFuelConfirmation) {
                \App\Models\FuelIssuance::where('delivery_id', $delivery->delivery_id)
                    ->where('status', 'pending')
                    ->update(['status' => 'cancelled']);
            }

            if ($delivery->request) {
                $itemPermitUpdate = [];
                if ($request->hasFile('item_permit')) {
                    $itemPermitUpdate['item_permit_path'] = $this->storeAreaPermitFile($request->file('item_permit'), 'permits/items');
                } elseif ($request->filled('item_permit')) {
                    $itemPermitUpdate['item_permit_path'] = $this->storeAreaPermitFile($request->input('item_permit'), 'permits/items');
                }
                if ($request->filled('item_permit_type')) {
                    $itemPermitUpdate['item_permit_type'] = $request->input('item_permit_type');
                }
                if (!empty($itemPermitUpdate)) {
                    $delivery->request->update($itemPermitUpdate);
                }
            }

            if ($odometer !== null && $delivery->vehicle) {
                $delivery->vehicle()->update([
                    'odometer_reading' => $odometer,
                ]);
            }

            /*
            |--------------------------------------------------------------------------
            | Mark driver busy
            |--------------------------------------------------------------------------
            */

            $delivery->driver()->update([
                'availability_status' => 'busy'
            ]);

            /*
            |--------------------------------------------------------------------------
            | Mark vehicle in use
            |--------------------------------------------------------------------------
            */

            $delivery->vehicle()->update([
                'status' => 'in_use'
            ]);

            /*
            |--------------------------------------------------------------------------
            | Record tracking event & notifications
            |--------------------------------------------------------------------------
            */

            $delCode = 'DLV' . str_pad((string) $delivery->delivery_id, 4, '0', STR_PAD_LEFT);
            $driverName = $delivery->driver?->user?->full_name ?: 'Driver';
            $plate = $delivery->vehicle?->plate_number ?: 'Vehicle';

            if ($needsFuelConfirmation) {
                AppNotification::notify(
                    'fuel',
                    "Pending Fuel Confirmation ({$delCode})",
                    "Trip ticket {$delCode} ({$plate}, {$driverName}) requests {$requestedFuelLiters} L of " . ($fuelTank?->fuel_type ?: 'fuel') . ". Confirm in Fuel Inventory to issue receipt and release for Pre-Trip Inspection.",
                    '/fuel-inventory'
                );
            } else {
                DeliveryTracking::create([
                    'delivery_id' => $delivery->delivery_id,
                    'status_update' => 'assigned',
                ]);

                if ($isReliefAssignment) {
                    $customerMsg = $cargoLoaded
                        ? "A relief truck ({$driverName}) has been dispatched to secure cargo and complete delivery #{$delCode}."
                        : "A replacement truck ({$driverName}) has been assigned and is heading to the pickup location for delivery #{$delCode}.";
                    AppNotification::notify('dispatch', 'Relief Truck Dispatched', $customerMsg, '/delivery');

                    if ($delivery->request?->customer_id) {
                        AppNotification::create([
                            'user_id' => $delivery->request->customer_id,
                            'title' => 'Relief Truck Dispatched (#' . $delCode . ')',
                            'message' => $customerMsg,
                            'type' => 'delivery_relief',
                            'data' => [
                                'delivery_id' => $delivery->delivery_id,
                                'is_relief' => true,
                                'cargo_loaded' => $cargoLoaded,
                            ],
                        ]);
                    }
                } else {
                    AppNotification::notify('dispatch', 'Delivery Assigned', "Delivery #{$delCode} assigned to {$driverName}.", '/delivery');

                    if ($delivery->request?->customer_id) {
                        AppNotification::notify(
                            'delivery_status',
                            "Driver Dispatched (#{$delCode})",
                            "Driver {$driverName} has been assigned to your shipment #{$delCode} and is preparing for dispatch.",
                            '/deliveries',
                            $delivery->request->customer_id
                        );
                    }
                }
            }

            try {
                \App\Events\DeliveryUpdated::dispatch($delivery);
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning("Reverb broadcast error: " . $e->getMessage());
            }

            return $delivery;
        });

        return response()->json(
            $updated
                ->fresh()
                ->load([
                    'request.customer',
                    'driver.user',
                    'vehicle',
                    'tracking'
                ])
        );
    }

    /*
    |--------------------------------------------------------------------------
    | ADVANCE DELIVERY STATUS
    |--------------------------------------------------------------------------
    */

    public function advanceStatus(Request $request, Delivery $delivery)
    {
        /*
        |--------------------------------------------------------------------------
        | Optional security check:
        | If a driver is calling this endpoint, make sure the delivery
        | actually belongs to that driver.
        |--------------------------------------------------------------------------
        */

        $user = $request->user();

        if (
            $user &&
            isset($user->role_id) &&
            (int) $user->role_id === 3
        ) {
            $driver = Driver::where(
                'user_id',
                $user->user_id
            )->first();

            if (!$driver) {
                return response()->json([
                    'message' => 'Driver profile not found.'
                ], 404);
            }

            if ((int) $delivery->driver_id !== (int) $driver->driver_id) {
                return response()->json([
                    'message' => 'You are not assigned to this delivery.'
                ], 403);
            }
        }

        /*
        |--------------------------------------------------------------------------
        | Find current status
        |--------------------------------------------------------------------------
        */

        $currentIndex = array_search(
            $delivery->status,
            self::STATUS_ORDER
        );

        if ($currentIndex === false) {
            return response()->json([
                'message' => 'Invalid delivery status.'
            ], 422);
        }

        /*
        |--------------------------------------------------------------------------
        | Already completed
        |--------------------------------------------------------------------------
        */

        if (
            $currentIndex >= count(self::STATUS_ORDER) - 1
        ) {
            return response()->json([
                'message' =>
                    'Delivery is already at its final status.'
            ], 422);
        }

        /*
        |--------------------------------------------------------------------------
        | Determine next status
        |--------------------------------------------------------------------------
        */

        $nextStatus = self::STATUS_ORDER[$currentIndex + 1];

        /*
        |--------------------------------------------------------------------------
        | Update everything in one transaction
        |--------------------------------------------------------------------------
        */

        DB::transaction(function () use (
            $delivery,
            $nextStatus
        ) {
            /*
            |--------------------------------------------------------------------------
            | Update delivery
            |--------------------------------------------------------------------------
            */

            $delivery->update([
                'status' => $nextStatus
            ]);

            /*
            |--------------------------------------------------------------------------
            | Create tracking record
            |--------------------------------------------------------------------------
            */

            DeliveryTracking::create([
                'delivery_id' => $delivery->delivery_id,
                'status_update' => $nextStatus,
            ]);

            /*
            |--------------------------------------------------------------------------
            | Completed delivery
            |--------------------------------------------------------------------------
            */

            if ($nextStatus === 'completed') {

                $delivery->update([
                    'end_time' => now()
                ]);

                $deliveryRequest = $delivery->request;

                /*
                |--------------------------------------------------------------------------
                | Downpayment handling
                |--------------------------------------------------------------------------
                */

                if (
                    $deliveryRequest &&
                    $deliveryRequest->payment_term === 'downpayment'
                ) {
                    $fullPrice =
                        $deliveryRequest->total_price ?? 0;

                    if (
                        (float) $delivery->trip_cost <
                        (float) $fullPrice
                    ) {
                        $delivery->update([
                            'trip_cost' => $fullPrice
                        ]);
                    }
                }

                /*
                |--------------------------------------------------------------------------
                | Driver becomes available
                |--------------------------------------------------------------------------
                */

                if ($delivery->driver) {
                    $delivery->driver()->update([
                        'availability_status' => 'available'
                    ]);
                }

                /*
                |--------------------------------------------------------------------------
                | Vehicle becomes available
                |--------------------------------------------------------------------------
                */

                if ($delivery->vehicle) {
                    $delivery->vehicle()->update([
                        'status' => 'available'
                    ]);
                }

                $this->autoIssueCollectionReceipt($delivery);
            }
        });

        /*
        |--------------------------------------------------------------------------
        | Return updated delivery
        |--------------------------------------------------------------------------
        */

        return response()->json(
            $delivery
                ->fresh()
                ->load([
                    'request.customer',
                    'driver.user',
                    'vehicle',
                    'tracking'
                ])
        );
    }

    public function acceptDelivery(Request $request, Delivery $delivery)
    {
        $driver = $this->assignedDriver($request, $delivery);

        if ($driver instanceof \Illuminate\Http\JsonResponse) {
            return $driver;
        }

        if ($delivery->fuel_issuance_status === 'pending' || $delivery->status === 'pending') {
            return response()->json([
                'message' => 'Fuel issuance must be confirmed before accepting this delivery.'
            ], 422);
        }

        $delCode = 'DEL' . str_pad($delivery->delivery_id, 4, '0', STR_PAD_LEFT);
        $driverName = $delivery->driver?->user?->full_name ?: 'Driver';

        $alreadyNotified = AppNotification::where('type', 'delivery')
            ->where('title', 'Delivery Accepted')
            ->where('message', 'like', "%#{$delCode}%")
            ->exists();

        if (!$alreadyNotified) {
            AppNotification::notify(
                'delivery',
                'Delivery Accepted',
                "Delivery #{$delCode} has been accepted by {$driverName}.",
                '/delivery'
            );

            if ($delivery->request?->customer_id) {
                AppNotification::notify(
                    'delivery_status',
                    "Delivery Accepted (#{$delCode})",
                    "Your delivery #{$delCode} has been accepted by {$driverName}.",
                    '/deliveries',
                    $delivery->request->customer_id
                );
            }
        }

        return response()->json($this->loadDriverDelivery($delivery));
    }

    public function updateDriverStatus(Request $request, Delivery $delivery)
    {
        $driver = $this->assignedDriver($request, $delivery);

        if ($driver instanceof \Illuminate\Http\JsonResponse) {
            return $driver;
        }

        $validated = $request->validate([
            'status' => 'required|in:accepted,arrived_pickup,loading_cargo,out_for_delivery,arrived_dropoff,unloading_cargo,returning_to_hq,completed',
            'photo' => 'nullable',
            'proof_of_delivery' => 'nullable',
            'received_by' => 'nullable|string|max:150',
            'delivery_notes' => 'nullable|string|max:1000',
        ]);

        $targetStatus = $validated['status'];

        if ($delivery->fuel_issuance_status === 'pending' || $delivery->status === 'pending') {
            return response()->json([
                'message' => 'Fuel issuance must be confirmed before accepting or starting this delivery.'
            ], 422);
        }

        if (
            $targetStatus === 'accepted' &&
            !$delivery->checklists()->where('type', 'pre_trip')->exists()
        ) {
            return response()->json([
                'message' => 'Complete the pre-trip checklist before starting navigation.'
            ], 422);
        }

        $requiredCargoChecklist = [
            'loading_cargo' => [
                'type' => 'pre_loading',
                'message' => 'Complete the pre-loading cargo checklist before starting loading.',
            ],
            'out_for_delivery' => [
                'type' => 'post_loading',
                'message' => 'Complete the post-loading cargo checklist before leaving for drop-off.',
            ],
            'unloading_cargo' => [
                'type' => 'pre_unloading',
                'message' => 'Complete the pre-unloading cargo checklist before starting unloading.',
            ],
            'completed' => [
                'type' => 'post_unloading',
                'message' => 'Complete the post-unloading cargo checklist before completing delivery.',
            ],
        ];

        if (
            isset($requiredCargoChecklist[$targetStatus]) &&
            !$delivery->checklists()->where('type', $requiredCargoChecklist[$targetStatus]['type'])->exists()
        ) {
            return response()->json([
                'message' => $requiredCargoChecklist[$targetStatus]['message']
            ], 422);
        }

        if ($delivery->status === $targetStatus) {
            return response()->json($this->loadDriverDelivery($delivery));
        }

        $currentIndex = array_search($delivery->status, self::STATUS_ORDER, true);
        $targetIndex = array_search($targetStatus, self::STATUS_ORDER, true);

        $canCompleteDirectly = ($targetStatus === 'completed' && in_array($delivery->status, ['unloading_cargo', 'returning_to_hq'], true));

        if (!$canCompleteDirectly && ($currentIndex === false || $targetIndex !== $currentIndex + 1)) {
            return response()->json([
                'message' => "Delivery cannot move from {$delivery->status} to {$targetStatus}."
            ], 422);
        }

        // Handle proof of delivery if supplied during completion
        if ($targetStatus === 'completed') {
            $photoInput = $request->file('photo')
                ?? $request->file('proof_of_delivery')
                ?? $request->input('photo')
                ?? $request->input('proof_of_delivery');

            $podUpdates = ['delivered_at' => now()];

            if ($photoInput) {
                $path = $this->storeProofOfDeliveryImage($photoInput, $delivery);
                if ($path) {
                    $podUpdates['proof_of_delivery_path'] = $path;
                    $podUpdates['receipt_photo'] = $path;
                }
            }

            if ($request->filled('received_by')) {
                $podUpdates['received_by'] = $request->input('received_by');
            }

            if ($request->filled('delivery_notes')) {
                $podUpdates['delivery_notes'] = $request->input('delivery_notes');
            }

            $delivery->update($podUpdates);
        }

        $this->setDeliveryStatus($delivery, $targetStatus);

        return response()->json($this->loadDriverDelivery($delivery));
    }

    public function submitProofOfDelivery(Request $request, Delivery $delivery)
    {
        $driver = $this->assignedDriver($request, $delivery);

        if ($driver instanceof \Illuminate\Http\JsonResponse) {
            return $driver;
        }

        $request->validate([
            'photo' => 'nullable',
            'proof_of_delivery' => 'nullable',
            'received_by' => 'nullable|string|max:150',
            'delivery_notes' => 'nullable|string|max:1000',
            'complete_delivery' => 'nullable',
        ]);

        $photoInput = $request->file('photo')
            ?? $request->file('proof_of_delivery')
            ?? $request->input('photo')
            ?? $request->input('proof_of_delivery');

        if (!$photoInput && !$delivery->proof_of_delivery_path && !$delivery->receipt_photo) {
            return response()->json([
                'message' => 'Proof of delivery photo is required.'
            ], 422);
        }

        $shouldComplete = $request->has('complete_delivery')
            ? filter_var($request->input('complete_delivery'), FILTER_VALIDATE_BOOLEAN)
            : true;

        if (
            $shouldComplete &&
            $delivery->status !== 'completed' &&
            !$delivery->checklists()->where('type', 'post_unloading')->exists()
        ) {
            return response()->json([
                'message' => 'Complete the post-unloading cargo checklist before submitting proof of delivery.'
            ], 422);
        }

        $updates = [
            'delivered_at' => now(),
        ];

        if ($photoInput) {
            $path = $this->storeProofOfDeliveryImage($photoInput, $delivery);
            if ($path) {
                $updates['proof_of_delivery_path'] = $path;
                $updates['receipt_photo'] = $path;
            }
        }

        if ($request->filled('received_by')) {
            $updates['received_by'] = $request->input('received_by');
        }

        if ($request->filled('delivery_notes')) {
            $updates['delivery_notes'] = $request->input('delivery_notes');
        }

        $delivery->update($updates);

        $hasPostTrip = $delivery->checklists()->where('type', 'post_trip')->exists();

        if ($shouldComplete && $delivery->status !== 'completed') {
            if ($hasPostTrip) {
                $this->setDeliveryStatus($delivery, 'completed');
            } else {
                // Hold completion until driver returns to HJY Headquarters and Staff finishes Post-Trip Inspection
                $this->setDeliveryStatus($delivery, 'returning_to_hq');

                $delCode = 'DLV' . str_pad((string) $delivery->delivery_id, 4, '0', STR_PAD_LEFT);
                $plate = $delivery->vehicle?->plate_number ?: 'Truck';
                $driverName = $delivery->driver?->user?->full_name ?: 'Driver';
                AppNotification::notify(
                    'delivery',
                    "POD Submitted — Returning to HQ ({$delCode})",
                    "Proof of delivery submitted for {$delCode} ({$plate}, {$driverName}). Driver is navigating back to HJY Headquarters.",
                    '/delivery'
                );
            }
        } elseif ($delivery->status === 'completed') {
            $this->autoIssueCollectionReceipt($delivery);
        }

        return response()->json([
            'message' => $hasPostTrip
                ? 'Proof of delivery recorded and delivery completed.'
                : 'Proof of delivery recorded. Please navigate back to HJY Headquarters.',
            'delivery' => $this->loadDriverDelivery($delivery),
        ]);
    }

    /**
     * Mark that the returning driver has arrived at HJY Headquarters.
     * Releases the driver back to On Duty (available) while keeping the vehicle in_use until Staff completes Post-Trip Inspection.
     */
    public function markArrivedAtHq(Request $request, Delivery $delivery)
    {
        $driver = $this->assignedDriver($request, $delivery);

        if ($driver instanceof \Illuminate\Http\JsonResponse) {
            return $driver;
        }

        if ($delivery->status === 'completed') {
            return response()->json([
                'message' => 'Delivery already completed.',
                'delivery' => $this->loadDriverDelivery($delivery),
            ]);
        }

        if ($delivery->status !== 'returning_to_hq') {
            return response()->json([
                'message' => 'Submit proof of delivery first before confirming HQ arrival.',
            ], 422);
        }

        $hasPostTrip = $delivery->checklists()->where('type', 'post_trip')->exists();

        if (!$delivery->hq_arrived_at) {
            DB::transaction(function () use ($delivery) {
                $delivery->update(['hq_arrived_at' => now()]);

                DeliveryTracking::create([
                    'delivery_id' => $delivery->delivery_id,
                    'status_update' => 'arrived_hq',
                ]);
            });
        }

        if ($hasPostTrip) {
            $this->setDeliveryStatus($delivery, 'completed');
        } else {
            // Release driver immediately on HQ arrival; vehicle stays in_use until Staff Post-Trip Inspection completes.
            if ($delivery->driver) {
                $delivery->driver->syncLeaveAndDutyStatus();
            }

            $delCode = 'DLV' . str_pad((string) $delivery->delivery_id, 4, '0', STR_PAD_LEFT);
            $plate = $delivery->vehicle?->plate_number ?: 'Truck';
            $driverName = $delivery->driver?->user?->full_name ?: 'Driver';
            AppNotification::notify(
                'inspection',
                "Arrived at HQ — Post-Trip Inspection Required ({$delCode})",
                "Truck {$plate} ({$driverName}) arrived at HJY Headquarters for {$delCode}. Complete Post-Trip Inspection (ending odometer & ending fuel) to release the vehicle.",
                '/delivery'
            );

            try {
                \App\Events\DeliveryUpdated::dispatch($delivery->fresh());
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning("Reverb broadcast error: " . $e->getMessage());
            }
        }

        return response()->json([
            'message' => $hasPostTrip
                ? 'Arrived at HJY Headquarters and delivery finalized.'
                : 'Arrived at HJY Headquarters. Trip completed on your side — vehicle awaiting post-trip inspection.',
            'delivery' => $this->loadDriverDelivery($delivery),
        ]);
    }

    private function storeProofOfDeliveryImage($imageInput, Delivery $delivery): ?string
    {
        if (empty($imageInput)) {
            return null;
        }

        if ($imageInput instanceof \Illuminate\Http\UploadedFile) {
            $filename = 'pod_' . $delivery->delivery_id . '_' . time() . '_' . Str::random(8) . '.' . $imageInput->getClientOriginalExtension();
            return $imageInput->storeAs('proof_of_delivery', $filename, 'public');
        }

        if (is_string($imageInput) && str_starts_with($imageInput, 'data:image/')) {
            try {
                if (preg_match('/^data:image\/(\w+);base64,/', $imageInput, $matches)) {
                    $ext = strtolower($matches[1]);
                    if (!in_array($ext, ['jpg', 'jpeg', 'png', 'webp'])) {
                        $ext = 'jpg';
                    }
                    $base64Data = substr($imageInput, strpos($imageInput, ',') + 1);
                    $decoded = base64_decode($base64Data);
                    if ($decoded !== false) {
                        $filename = 'pod_' . $delivery->delivery_id . '_' . time() . '_' . Str::random(8) . '.' . $ext;
                        Storage::disk('public')->put('proof_of_delivery/' . $filename, $decoded);
                        return 'proof_of_delivery/' . $filename;
                    }
                }
            } catch (\Throwable $e) {
                Log::warning('Failed to decode proof of delivery image: ' . $e->getMessage());
            }
        }

        if (is_string($imageInput) && !str_starts_with($imageInput, 'data:image/')) {
            return $imageInput;
        }

        return null;
    }

    private function storeChecklistPhotos(Request $request, Delivery $delivery, ?DeliveryChecklist $existing = null): array
    {
        $stored = is_array($existing?->photos) ? $existing->photos : [];
        $folder = 'checklists/delivery_' . $delivery->delivery_id;

        if ($request->hasFile('photos')) {
            $newPhotos = [];
            $files = $request->file('photos');
            if (!is_array($files)) {
                $files = [$files];
            }
            foreach ($files as $file) {
                if (!$file || !$file->isValid()) {
                    continue;
                }
                $ext = strtolower($file->getClientOriginalExtension() ?: 'jpg');
                $filename = 'chk_' . time() . '_' . Str::random(8) . '.' . $ext;
                $newPhotos[] = $file->storeAs($folder, $filename, 'public');
            }
            if (!empty($newPhotos)) {
                return array_values(array_unique(array_merge($stored, $newPhotos)));
            }
        }

        $inputPhotos = $request->input('photos');
        if (is_string($inputPhotos)) {
            $decodedList = json_decode($inputPhotos, true);
            if (is_array($decodedList)) {
                $inputPhotos = $decodedList;
            }
        }

        if (is_array($inputPhotos) && !empty($inputPhotos)) {
            $newPhotos = [];
            foreach ($inputPhotos as $photo) {
                if (!is_string($photo) || trim($photo) === '') {
                    continue;
                }
                $trimmed = trim($photo);
                if (str_starts_with($trimmed, 'data:')) {
                    if (preg_match('/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/s', $trimmed, $matches)) {
                        $ext = strtolower($matches[1]) === 'jpeg' ? 'jpg' : strtolower($matches[1]);
                        $bytes = base64_decode($matches[2]);
                        if ($bytes !== false) {
                            $filename = 'chk_' . time() . '_' . Str::random(8) . '.' . $ext;
                            Storage::disk('public')->put($folder . '/' . $filename, $bytes);
                            $newPhotos[] = $folder . '/' . $filename;
                        }
                    }
                } elseif (preg_match('/^https?:\/\//i', $trimmed) || str_contains($trimmed, 'checklists/')) {
                    $clean = preg_replace('#^https?://[^/]+/storage/#i', '', $trimmed);
                    $newPhotos[] = ltrim($clean, '/');
                }
            }
            if (!empty($newPhotos)) {
                return array_values(array_unique(array_merge($stored, $newPhotos)));
            }
        }

        return $stored;
    }

    public function saveChecklist(Request $request, Delivery $delivery)
    {
        $user = $request->user();
        $isStaffOrAdmin = $user && (
            in_array((int) $user->role_id, [1, 2, 5]) ||
            strtolower($user->role?->role_name ?? '') === 'staff' ||
            strtolower($user->role?->role_name ?? '') === 'admin'
        );

        if ($user && !$isStaffOrAdmin) {
            $driver = $this->assignedDriver($request, $delivery);

            if ($driver instanceof \Illuminate\Http\JsonResponse) {
                return $driver;
            }
        }

        if (is_string($request->input('items'))) {
            $decodedItems = json_decode($request->input('items'), true);
            if (is_array($decodedItems)) {
                $request->merge(['items' => $decodedItems]);
            }
        }

        $validated = $request->validate([
            'type' => 'required|in:pre_trip,post_trip,pre_loading,post_loading,pre_unloading,post_unloading',
            'items' => 'required|array|min:1',
            'items.*' => 'nullable',
            'remarks' => 'nullable|string|max:1000',
            'starting_odometer' => 'nullable|numeric|min:0',
            'ending_odometer' => 'nullable|numeric|min:0',
            'starting_fuel' => 'nullable|numeric|min:0',
            'ending_fuel' => 'nullable|numeric|min:0',
            'photos' => 'nullable',
        ]);

        if (in_array(null, array_values($validated['items']), true)) {
            return response()->json([
                'message' => 'Complete every checklist item before continuing.'
            ], 422);
        }

        if ($validated['type'] === 'post_trip' && !in_array($delivery->status, ['returning_to_hq', 'arrived', 'delivered', 'in_transit', 'completed'])) {
            return response()->json([
                'message' => 'Finish the delivery route before submitting the post-trip checklist.'
            ], 422);
        }

        $cargoStageAllowedStatuses = [
            'pre_loading' => ['accepted', 'arrived_pickup', 'loading_cargo'],
            'post_loading' => ['loading_cargo', 'out_for_delivery'],
            'pre_unloading' => ['out_for_delivery', 'arrived_dropoff', 'unloading_cargo'],
            'post_unloading' => ['unloading_cargo', 'returning_to_hq', 'completed'],
        ];

        if (
            isset($cargoStageAllowedStatuses[$validated['type']]) &&
            !in_array($delivery->status, $cargoStageAllowedStatuses[$validated['type']], true)
        ) {
            $label = str_replace('_', '-', $validated['type']);
            return response()->json([
                'message' => "Cannot submit the {$label} checklist while delivery status is {$delivery->status}."
            ], 422);
        }

        if ($validated['type'] === 'pre_trip') {
            if (!isset($validated['starting_odometer'])) {
                return response()->json([
                    'message' => 'Starting odometer reading is required to complete the pre-trip inspection.'
                ], 422);
            }
        }

        if ($validated['type'] === 'post_trip') {
            if (!isset($validated['ending_odometer']) || !isset($validated['ending_fuel'])) {
                return response()->json([
                    'message' => 'Ending odometer and ending fuel readings are required to complete the post-trip inspection.'
                ], 422);
            }

            $preTripOdo = $delivery->starting_odometer
                ?? DeliveryChecklist::where('delivery_id', $delivery->delivery_id)
                    ->where('type', 'pre_trip')
                    ->value('starting_odometer');

            if ($preTripOdo !== null && (float) $validated['ending_odometer'] < (float) $preTripOdo) {
                return response()->json([
                    'message' => 'Ending odometer (' . number_format((float) $validated['ending_odometer'], 0) . ' km) cannot be less than starting odometer (' . number_format((float) $preTripOdo, 0) . ' km).'
                ], 422);
            }
        }

        $existingChecklist = DeliveryChecklist::where('delivery_id', $delivery->delivery_id)
            ->where('type', $validated['type'])
            ->first();
        $storedPhotos = $this->storeChecklistPhotos($request, $delivery, $existingChecklist);

        if (
            in_array($validated['type'], ['pre_loading', 'post_loading', 'pre_unloading', 'post_unloading'], true) &&
            empty($storedPhotos)
        ) {
            return response()->json([
                'message' => 'Please capture at least one photo proof of cargo condition before continuing.',
            ], 422);
        }

        $inspectorId = $user?->user_id;
        $inspectorName = $user?->full_name ?? $user?->name ?? $request->input('inspector_name', 'Authorized Inspector');

        $checklistData = array_merge($validated, [
            'photos' => $storedPhotos,
            'inspected_by' => $inspectorId,
            'inspector_name' => $inspectorName,
            'completed_at' => now(),
        ]);

        $checklist = DeliveryChecklist::updateOrCreate(
            [
                'delivery_id' => $delivery->delivery_id,
                'type' => $validated['type'],
            ],
            $checklistData
        );

        $delCode = 'DLV' . str_pad((string) $delivery->delivery_id, 4, '0', STR_PAD_LEFT);
        $plate = $delivery->vehicle?->plate_number ?: 'Vehicle';
        $photoCountNote = !empty($storedPhotos) ? (' with ' . count($storedPhotos) . ' inspection photo(s)') : '';

        if ($validated['type'] === 'pre_trip') {
            $preTripUpdate = [
                'starting_odometer' => $validated['starting_odometer'],
            ];
            if (isset($validated['starting_fuel'])) {
                $preTripUpdate['starting_fuel'] = $validated['starting_fuel'];
            } elseif ($delivery->starting_fuel === null) {
                $fallbackFuel = $delivery->fuel_issued ?? $delivery->vehicle?->fuel_level;
                if ($fallbackFuel !== null) {
                    $preTripUpdate['starting_fuel'] = $fallbackFuel;
                }
            }
            $delivery->update($preTripUpdate);
            if ($delivery->vehicle) {
                $delivery->vehicle->update(['odometer_reading' => $validated['starting_odometer']]);
            }

            AppNotification::notify(
                'checklist',
                "Pre-Trip Inspection Completed ({$delCode})",
                "{$inspectorName} completed pre-trip inspection for {$plate} ({$delCode}){$photoCountNote}.",
                "/delivery?deliveryId={$delivery->delivery_id}"
            );

            try {
                \App\Events\DeliveryUpdated::dispatch($delivery->fresh());
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning("Reverb broadcast error: " . $e->getMessage());
            }
        }

        if ($validated['type'] === 'post_trip') {
            $updateData = [
                'ending_odometer' => $validated['ending_odometer'],
                'ending_fuel' => $validated['ending_fuel'],
            ];
            $delivery->update($updateData);

            if ($delivery->vehicle) {
                $delivery->vehicle->update([
                    'odometer_reading' => $validated['ending_odometer'],
                    'fuel_level' => $validated['ending_fuel'],
                ]);
            }

            AppNotification::notify(
                'checklist',
                "Post-Trip Inspection Completed ({$delCode})",
                "{$inspectorName} completed post-trip inspection for {$plate} ({$delCode}){$photoCountNote}.",
                "/delivery?deliveryId={$delivery->delivery_id}"
            );

            if ($delivery->status !== 'completed') {
                $this->setDeliveryStatus($delivery, 'completed');
            } else {
                $delivery->update(['end_time' => $delivery->end_time ?: now()]);
                try {
                    \App\Events\DeliveryUpdated::dispatch($delivery->fresh());
                } catch (\Throwable $e) {
                    \Illuminate\Support\Facades\Log::warning("Reverb broadcast error: " . $e->getMessage());
                }
            }
        }

        return response()->json([
            'checklist' => $checklist->fresh()->load('inspector'),
            'delivery' => $this->loadDriverDelivery($delivery),
        ]);
    }

    public function updateLocation(Request $request, Delivery $delivery)
    {
        $driver = $this->assignedDriver($request, $delivery);

        if ($driver instanceof \Illuminate\Http\JsonResponse) {
            return $driver;
        }

        $validated = $request->validate([
            'latitude' => 'required|numeric|between:-90,90',
            'longitude' => 'required|numeric|between:-180,180',
            'speed' => 'nullable|numeric|min:0|max:200',
        ]);

        $speed = null;
        if ($request->filled('speed') && is_numeric($request->input('speed'))) {
            $speed = round((float) $request->input('speed'), 1);
        } else {
            // Automatically derive speed from previous GPS ping if available
            $lastPing = DeliveryTracking::where('delivery_id', $delivery->delivery_id)
                ->whereNotNull('latitude')
                ->whereNotNull('longitude')
                ->orderBy('tracking_id', 'desc')
                ->first();

            if ($lastPing && $lastPing->latitude && $lastPing->longitude && $lastPing->timestamp) {
                $lat1 = (float) $lastPing->latitude;
                $lon1 = (float) $lastPing->longitude;
                $lat2 = (float) $validated['latitude'];
                $lon2 = (float) $validated['longitude'];

                $latDelta = deg2rad($lat2 - $lat1);
                $lonDelta = deg2rad($lon2 - $lon1);
                $a = sin($latDelta / 2) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * (sin($lonDelta / 2) ** 2);
                $distKm = 6371 * 2 * atan2(sqrt($a), sqrt(1 - $a));

                $deltaSec = abs(now()->diffInSeconds($lastPing->timestamp));
                if ($distKm < 0.003) {
                    $speed = 0.0;
                } elseif ($deltaSec >= 1 && $deltaSec <= 1800) {
                    $computed = ($distKm / ($deltaSec / 3600));
                    $speed = round(min(140, $computed), 1);
                }
            }
        }

        $tracking = DeliveryTracking::create([
            'delivery_id' => $delivery->delivery_id,
            'latitude' => $validated['latitude'],
            'longitude' => $validated['longitude'],
            'speed' => $speed,
            'status_update' => $delivery->status,
            'timestamp' => now(),
        ]);

        try {
            \App\Events\DeliveryLocationUpdated::dispatch($delivery, $tracking);
        } catch (\Throwable $e) {
            \Log::warning('DeliveryLocationUpdated broadcast failed: ' . $e->getMessage());
        }

        return response()->json($tracking, 201);
    }

    private function assignedDriver(Request $request, Delivery $delivery)
    {
        $driver = Driver::where('user_id', $request->user()->user_id)->first();

        if (!$driver) {
            return response()->json([
                'message' => 'Driver profile not found.'
            ], 404);
        }

        if ((int) $delivery->driver_id !== (int) $driver->driver_id) {
            return response()->json([
                'message' => 'You are not assigned to this delivery.'
            ], 403);
        }

        return $driver;
    }

    private function setDeliveryStatus(Delivery $delivery, string $status): void
    {
        DB::transaction(function () use ($delivery, $status) {
            $updates = ['status' => $status];

            if ($status === 'accepted' && !$delivery->start_time) {
                $updates['start_time'] = now();
            }

            if ($status === 'completed') {
                $updates['end_time'] = now();
                $updates['hq_arrived_at'] = $delivery->hq_arrived_at ?: now();

                $deliveryRequest = $delivery->request;

                if (
                    $deliveryRequest &&
                    $deliveryRequest->payment_term === 'downpayment' &&
                    (float) $delivery->trip_cost < (float) ($deliveryRequest->total_price ?? 0)
                ) {
                    $updates['trip_cost'] = $deliveryRequest->total_price;
                }

                // If ending_odometer is missing but starting_odometer exists, compute and update
                if ($delivery->ending_odometer === null && $delivery->starting_odometer !== null) {
                    $distance = (float) ($deliveryRequest?->distance_km ?? 0);
                    $calculatedEnding = round((float) $delivery->starting_odometer + $distance, 2);
                    $updates['ending_odometer'] = $calculatedEnding;
                    if ($delivery->vehicle) {
                        $delivery->vehicle->update(['odometer_reading' => $calculatedEnding]);
                    }
                } elseif ($delivery->ending_odometer !== null && $delivery->vehicle) {
                    $delivery->vehicle->update(['odometer_reading' => $delivery->ending_odometer]);
                }
            }

            $delivery->update($updates);

            DeliveryTracking::create([
                'delivery_id' => $delivery->delivery_id,
                'status_update' => $status,
            ]);

            $delCode = 'DEL' . str_pad($delivery->delivery_id, 4, '0', STR_PAD_LEFT);
            $statusStr = ucwords(str_replace('_', ' ', $status));
            $driverName = $delivery->driver?->user?->full_name ?: 'Driver';

            $adminTitle = $status === 'accepted' ? 'Delivery Is On Route' : "Delivery {$statusStr}";
            $adminMsg = $status === 'accepted'
                ? "Delivery #{$delCode} ({$driverName}) is on route."
                : "Delivery #{$delCode} ({$driverName}) is now {$statusStr}.";
            $customerTitle = $status === 'accepted'
                ? "Delivery Is On Route (#{$delCode})"
                : "Delivery {$statusStr} (#{$delCode})";
            $customerMsg = $status === 'accepted'
                ? "Your delivery #{$delCode} is on route."
                : "Your delivery #{$delCode} is now {$statusStr}.";

            AppNotification::notify('delivery', $adminTitle, $adminMsg, '/delivery');

            if ($delivery->request?->customer_id) {
                AppNotification::notify(
                    'delivery_status',
                    $customerTitle,
                    $customerMsg,
                    '/deliveries',
                    $delivery->request->customer_id
                );
            }

            try {
                \App\Events\DeliveryUpdated::dispatch($delivery);
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning("Reverb broadcast error: " . $e->getMessage());
            }

            if ($status === 'completed') {
                if ($delivery->driver) {
                    $delivery->driver->syncLeaveAndDutyStatus();
                }

                if ($delivery->vehicle) {
                    $delivery->vehicle()->update(['status' => 'available']);
                }

                $this->autoIssueCollectionReceipt($delivery);
            }
        });

        // Send automated Gmail milestone updates to the customer on key arrival & transit steps
        if (in_array($status, ['arrived_pickup', 'out_for_delivery', 'arrived_dropoff'], true)) {
            $this->sendCustomerDeliveryMilestoneEmail($delivery, $status);
        }
    }

    private function sendCustomerDeliveryMilestoneEmail(Delivery $delivery, string $status): void
    {
        try {
            $delivery->loadMissing(['request.customer', 'driver.user', 'vehicle']);
            $customer = $delivery->request?->customer;
            $customerEmail = $customer?->email;
            if (empty($customerEmail)) {
                return;
            }

            $delCode = 'DLV' . str_pad($delivery->delivery_id, 4, '0', STR_PAD_LEFT);
            $customerName = e($customer->full_name ?: 'Valued Customer');
            $driverName = e($delivery->driver?->user?->full_name ?: 'Assigned Driver');
            $driverPhone = e($delivery->driver?->user?->phone ?: 'N/A');
            $plate = e($delivery->vehicle?->plate_number ?: 'N/A');
            $pickup = e($delivery->request?->pickup_address ?: 'Pickup Location');
            $dropoff = e($delivery->request?->dropoff_address ?: 'Drop-off Location');

            if ($status === 'arrived_pickup') {
                $subject = "HJY Trucking - Driver Arrived at Pickup Location (#{$delCode})";
                $badge = 'ARRIVED AT PICKUP';
                $headline = 'Your Driver Has Arrived at the Pickup Location';
                $body = "Driver <strong>{$driverName}</strong> (Plate: <strong>{$plate}</strong>) has arrived at <strong>{$pickup}</strong> and is ready to load your cargo. Please meet the driver or answer their call.";
            } elseif ($status === 'out_for_delivery') {
                $subject = "HJY Trucking - Your Cargo Is Now On Delivery (#{$delCode})";
                $badge = 'ON DELIVERY';
                $headline = 'Your Cargo Is Now On the Way to Drop-off';
                $body = "Your cargo has been loaded and driver <strong>{$driverName}</strong> (Plate: <strong>{$plate}</strong>) is now navigating to <strong>{$dropoff}</strong>. Please ensure someone is ready to receive the shipment.";
            } else {
                $subject = "HJY Trucking - Driver Arrived at Drop-off Location (#{$delCode})";
                $badge = 'ARRIVED AT DROP-OFF';
                $headline = 'Your Driver Has Arrived at the Drop-off Location';
                $body = "Driver <strong>{$driverName}</strong> (Plate: <strong>{$plate}</strong>) has arrived at <strong>{$dropoff}</strong> and is ready for cargo unloading. Please meet the driver or answer their call.";
            }

            Mail::send([], [], function ($message) use ($customerEmail, $subject, $badge, $headline, $body, $customerName, $delCode, $driverName, $driverPhone, $plate) {
                $message->to($customerEmail)
                    ->subject($subject)
                    ->html("
                        <div style='font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; padding: 28px 24px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff;'>
                            <div style='text-align: center; margin-bottom: 20px; padding-bottom: 14px; border-bottom: 2px solid #b91c1c;'>
                                <h2 style='color: #b91c1c; margin: 0; font-size: 21px; font-weight: 800;'>HJY TRUCKING SERVICES</h2>
                                <p style='color: #64748b; font-size: 12px; margin: 4px 0 0; font-weight: 700;'>{$badge} &bull; #{$delCode}</p>
                            </div>
                            <p style='color: #1e293b; font-size: 15px;'>Hello <strong>{$customerName}</strong>,</p>
                            <h3 style='color: #0f172a; font-size: 16px; margin: 8px 0 10px;'>{$headline}</h3>
                            <p style='color: #334155; font-size: 14px; line-height: 1.6;'>{$body}</p>
                            <div style='background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; margin: 18px 0; font-size: 13.5px; color: #334155;'>
                                <p style='margin: 4px 0;'><strong>Delivery Reference:</strong> #{$delCode}</p>
                                <p style='margin: 4px 0;'><strong>Driver:</strong> {$driverName}</p>
                                <p style='margin: 4px 0;'><strong>Driver Contact:</strong> {$driverPhone}</p>
                                <p style='margin: 4px 0;'><strong>Truck Plate No.:</strong> {$plate}</p>
                            </div>
                            <p style='color: #64748b; font-size: 12.5px; margin: 0;'>You can also track live progress inside the HJY Customer Mobile App.</p>
                            <hr style='border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;'>
                            <p style='color: #94a3b8; font-size: 11.5px; text-align: center; margin: 0;'>HJY Trucking Services &bull; Cagayan de Oro City, Mindanao, Philippines</p>
                        </div>
                    ");
            });
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning("Customer milestone email failed ({$status}): " . $e->getMessage());
        }
    }

    private function loadDriverDelivery(Delivery $delivery): Delivery
    {
        return $delivery->fresh()->load([
            'request.customer',
            'driver.user',
            'vehicle',
            'assignedBy',
            'permit',
            'tracking',
            'checklists.inspector',
            'reviews',
            'strandedDriver.user',
            'strandedVehicle',
            'reliefIncident',
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | PROPOSE RESCHEDULE FOR UNASSIGNED DELIVERY
    |--------------------------------------------------------------------------
    */
    public function proposeReschedule(Request $request, Delivery $delivery)
    {
        $validated = $request->validate([
            'proposed_date' => 'required|date',
            'proposed_time_slot' => 'nullable|string|max:100',
            'note' => 'nullable|string|max:500',
        ]);

        $deliveryRequest = $delivery->request;
        if (!$deliveryRequest) {
            return response()->json(['message' => 'Associated delivery request not found.'], 404);
        }

        $deliveryRequest->update([
            'reschedule_proposed_date' => $validated['proposed_date'],
            'reschedule_proposed_time_slot' => $validated['proposed_time_slot'] ?? '09:00 AM',
            'reschedule_status' => 'proposed',
        ]);

        if ($deliveryRequest->customer_id) {
            AppNotification::create([
                'user_id' => $deliveryRequest->customer_id,
                'title' => 'Reschedule Proposed for Delivery DLV' . str_pad($delivery->delivery_id, 4, '0', STR_PAD_LEFT),
                'message' => 'HJY Trucking proposed dispatch on ' . date('M d, Y', strtotime($validated['proposed_date'])) . ' at ' . ($validated['proposed_time_slot'] ?? '09:00 AM') . ' based on driver availability. Tap to confirm.',
                'type' => 'delivery_reschedule',
                'data' => [
                    'delivery_id' => $delivery->delivery_id,
                    'request_id' => $deliveryRequest->request_id,
                    'proposed_date' => $validated['proposed_date'],
                    'proposed_time_slot' => $validated['proposed_time_slot'] ?? '09:00 AM',
                ],
                'is_read' => false,
            ]);
        }

        return response()->json([
            'message' => 'Reschedule proposal sent to customer successfully.',
            'delivery' => $delivery->fresh()->load(['request.customer', 'driver.user', 'vehicle']),
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | ACCEPT PROPOSED RESCHEDULE (CUSTOMER OR DISPATCHER)
    |--------------------------------------------------------------------------
    */
    public function acceptReschedule(Request $request, Delivery $delivery)
    {
        $deliveryRequest = $delivery->request;
        if (!$deliveryRequest) {
            return response()->json(['message' => 'Associated delivery request not found.'], 404);
        }

        $selectedDate = $request->input('selected_date') ?: $deliveryRequest->reschedule_proposed_date;
        $selectedSlot = $request->input('selected_time_slot') ?: $deliveryRequest->reschedule_proposed_time_slot ?: '09:00 AM';

        $deliveryRequest->update([
            'is_scheduled' => true,
            'scheduled_date' => $selectedDate,
            'scheduled_time_slot' => $selectedSlot,
            'reschedule_status' => 'accepted',
        ]);

        $customerName = $deliveryRequest->customer?->full_name ?: 'Customer';
        $delCode = 'DLV' . str_pad($delivery->delivery_id, 4, '0', STR_PAD_LEFT);
        AppNotification::notify(
            'dispatch',
            'Reschedule Confirmed by Customer',
            "{$customerName} accepted proposed reschedule for #{$delCode} on {$selectedDate} ({$selectedSlot}). Ready for dispatch.",
            '/dispatch'
        );

        return response()->json([
            'message' => 'Delivery schedule confirmed successfully.',
            'delivery' => $delivery->fresh()->load(['request.customer', 'driver.user', 'vehicle']),
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | NOTIFY CUSTOMER OF DELIVERY DELAY
    |--------------------------------------------------------------------------
    */
    public function notifyDelay(Request $request, Delivery $delivery)
    {
        $validated = $request->validate([
            'revised_eta' => 'nullable|string|max:100',
            'delay_reason' => 'nullable|string|max:255',
            'custom_message' => 'nullable|string|max:1000',
        ]);

        $deliveryRequest = $delivery->request;
        $delCode = 'DLV' . str_pad($delivery->delivery_id, 4, '0', STR_PAD_LEFT);

        $reason = $validated['delay_reason'] ?? $delivery->delay_reason ?? 'Transit or weather delay';
        $revisedEta = $validated['revised_eta'] ?? null;

        // Build notification message
        if (!empty($validated['custom_message'])) {
            $msg = $validated['custom_message'];
        } else {
            $msg = "Shipment #{$delCode} is experiencing a delay due to {$reason}.";
            if ($revisedEta) {
                $msg .= " Revised estimated arrival: {$revisedEta}.";
            }
            $msg .= " We appreciate your patience as our fleet navigates safely.";
        }

        $updateData = [
            'delay_notified_at' => now(),
            'delay_reason' => $reason,
        ];

        // If a parsed date is supplied in revised_eta
        if ($revisedEta && strtotime($revisedEta)) {
            $updateData['estimated_delivery_date'] = date('Y-m-d H:i:s', strtotime($revisedEta));
        }

        $delivery->update($updateData);

        if ($deliveryRequest && $deliveryRequest->customer_id) {
            AppNotification::notify(
                'delivery_delay',
                "Delivery Delay Notice (#{$delCode})",
                $msg,
                '/customer/tracking',
                $deliveryRequest->customer_id
            );
        }

        // Also notify dispatch team
        AppNotification::notify(
            'delivery_delay',
            "Delay Notice Sent (#{$delCode})",
            "Customer notified of delay for #{$delCode}. Reason: {$reason}.",
            '/delivery'
        );

        DeliveryTracking::create([
            'delivery_id' => $delivery->delivery_id,
            'status_update' => 'delay_notified',
        ]);

        try {
            \App\Events\DeliveryUpdated::dispatch($delivery);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning("Reverb broadcast error: " . $e->getMessage());
        }

        return response()->json([
            'message' => 'Delay notification sent to customer successfully.',
            'delivery' => $delivery->fresh()->load(['request.customer', 'driver.user', 'vehicle']),
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | PING DRIVER FOR STATUS / DELAY REASON
    |--------------------------------------------------------------------------
    */
    public function pingDriver(Request $request, Delivery $delivery)
    {
        $validated = $request->validate([
            'inquiry_type' => 'required|string|max:100',
            'note' => 'nullable|string|max:500',
        ]);

        $delCode = 'DLV' . str_pad($delivery->delivery_id, 4, '0', STR_PAD_LEFT);
        $typeLabels = [
            'traffic' => 'Heavy traffic check',
            'weather' => 'Adverse weather check',
            'mechanical' => 'Vehicle mechanical status inquiry',
            'rest_stop' => 'Mandatory rest stop inquiry',
            'general' => 'Status and progress check',
        ];
        $label = $typeLabels[$validated['inquiry_type']] ?? 'Status inquiry';
        $note = !empty($validated['note']) ? " Note: {$validated['note']}" : '';

        $driver = $delivery->driver;
        if ($driver && $driver->user_id) {
            AppNotification::notify(
                'driver_inquiry',
                "Urgent Dispatch Inquiry (#{$delCode})",
                "Dispatch requested a {$label} for shipment #{$delCode}.{$note} Please confirm your current status.",
                '/driver/tasks',
                $driver->user_id
            );
        }

        DeliveryTracking::create([
            'delivery_id' => $delivery->delivery_id,
            'status_update' => 'driver_pinged',
        ]);

        try {
            \App\Events\DeliveryUpdated::dispatch($delivery);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning("Reverb broadcast error: " . $e->getMessage());
        }

        return response()->json([
            'message' => 'Status check alert sent to driver device.',
            'delivery' => $delivery->fresh()->load(['request.customer', 'driver.user', 'vehicle']),
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | RECORD DELAY REASON & REVISED ETA
    |--------------------------------------------------------------------------
    */
    public function recordDelayReason(Request $request, Delivery $delivery)
    {
        $validated = $request->validate([
            'delay_reason' => 'required|string|max:255',
            'revised_eta' => 'nullable|date',
            'remarks' => 'nullable|string|max:500',
        ]);

        $delivery->update([
            'delay_reason' => $validated['delay_reason'],
            'estimated_delivery_date' => $validated['revised_eta'] ?? $delivery->estimated_delivery_date,
            'remarks' => $validated['remarks'] ?? $delivery->remarks,
        ]);

        try {
            \App\Events\DeliveryUpdated::dispatch($delivery);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning("Reverb broadcast error: " . $e->getMessage());
        }

        return response()->json([
            'message' => 'Delay details saved.',
            'delivery' => $delivery->fresh()->load(['request.customer', 'driver.user', 'vehicle']),
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | ISSUE COLLECTION RECEIPT
    |--------------------------------------------------------------------------
    */
    public function issueCollectionReceipt(Request $request, Delivery $delivery)
    {
        $validated = $request->validate([
            'collection_receipt_no' => 'required|string|max:50',
            'collection_receipt_amount' => 'required|numeric|min:0',
            'collection_receipt_payment_mode' => 'required|string|max:50',
            'collection_receipt_notes' => 'nullable|string|max:1000',
            'receipt_photo' => 'nullable',
        ]);

        $receiptPath = null;
        if ($request->hasFile('receipt_photo')) {
            $file = $request->file('receipt_photo');
            $filename = 'cr_' . $delivery->delivery_id . '_' . time() . '.' . $file->getClientOriginalExtension();
            $file->storeAs('collection_receipts', $filename, 'public');
            $receiptPath = 'collection_receipts/' . $filename;
        } elseif ($request->filled('receipt_photo')) {
            $dataUrl = $request->input('receipt_photo');
            if (str_starts_with($dataUrl, 'data:image/')) {
                try {
                    $parts = explode(',', $dataUrl, 2);
                    if (count($parts) === 2) {
                        $decoded = base64_decode($parts[1]);
                        $ext = 'jpg';
                        if (str_contains($parts[0], 'png')) $ext = 'png';
                        elseif (str_contains($parts[0], 'webp')) $ext = 'webp';
                        $filename = 'cr_' . $delivery->delivery_id . '_' . time() . '.' . $ext;
                        Storage::disk('public')->put('collection_receipts/' . $filename, $decoded);
                        $receiptPath = 'collection_receipts/' . $filename;
                    }
                } catch (\Throwable $e) {
                    Log::warning("Collection receipt photo decode failed: " . $e->getMessage());
                }
            } elseif (!str_starts_with($dataUrl, 'data:')) {
                $receiptPath = $dataUrl;
            }
        }

        $delivery->update([
            'collection_receipt_no' => $validated['collection_receipt_no'],
            'collection_receipt_amount' => $validated['collection_receipt_amount'],
            'collection_receipt_payment_mode' => $validated['collection_receipt_payment_mode'],
            'collection_receipt_notes' => $validated['collection_receipt_notes'] ?? null,
            'collection_receipt_path' => $receiptPath ?: $delivery->collection_receipt_path,
            'collection_receipt_issued_at' => now(),
            'collection_receipt_issued_by' => $request->user()?->user_id,
            'payment_verification' => 'approved',
        ]);

        // Notify customer
        if ($delivery->request?->customer_id) {
            AppNotification::create([
                'user_id' => $delivery->request->customer_id,
                'title' => 'Collection Receipt Issued',
                'message' => 'Official Collection Receipt ' . $validated['collection_receipt_no'] . ' for ₱' . number_format($validated['collection_receipt_amount'], 2) . ' has been issued for your delivery.',
                'type' => 'collection_receipt',
                'data' => [
                    'delivery_id' => $delivery->delivery_id,
                    'receipt_no' => $validated['collection_receipt_no'],
                    'amount' => $validated['collection_receipt_amount'],
                ],
                'is_read' => false,
            ]);
        }

        try {
            \App\Events\DeliveryUpdated::dispatch($delivery);
        } catch (\Throwable $e) {}

        return response()->json([
            'message' => 'Collection receipt issued successfully.',
            'delivery' => $delivery->fresh()->load(['request.customer', 'driver.user', 'vehicle', 'receiptIssuer']),
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | AUTOMATICALLY ISSUE & EMAIL COLLECTION RECEIPT ON COMPLETION
    |--------------------------------------------------------------------------
    */
    public function autoIssueCollectionReceipt(Delivery $delivery): void
    {
        if (!empty($delivery->collection_receipt_no)) {
            return;
        }

        $deliveryRequest = $delivery->request;
        $totalPrice = (float) ($deliveryRequest?->total_price ?? $delivery->trip_cost ?? 0);
        $paymentMode = $deliveryRequest?->payment_method 
            ? ucwords(str_replace('_', ' ', $deliveryRequest->payment_method)) 
            : 'Cash';

        $paddedId = str_pad($delivery->delivery_id, 4, '0', STR_PAD_LEFT);
        $datePart = now()->format('Ymd');
        $randSuffix = rand(1000, 9999);
        $receiptNo = "CR-{$paddedId}-{$datePart}-{$randSuffix}";

        $receiptPath = $delivery->proof_of_delivery_path 
            ?? $delivery->receipt_photo 
            ?? $deliveryRequest?->payment_receipt_path;

        $delivery->update([
            'collection_receipt_no' => $receiptNo,
            'collection_receipt_amount' => $totalPrice,
            'collection_receipt_payment_mode' => $paymentMode,
            'collection_receipt_notes' => 'Official Collection Receipt automatically generated upon delivery completion & consignee proof of delivery submission.',
            'collection_receipt_path' => $receiptPath,
            'collection_receipt_issued_at' => now(),
            'payment_verification' => 'approved',
        ]);

        // 1. In-App Notification to Customer & Dispatch Staff
        if ($deliveryRequest?->customer_id) {
            try {
                AppNotification::notify(
                    'collection_receipt',
                    'Collection Receipt Issued',
                    "Official Collection Receipt {$receiptNo} for ₱" . number_format($totalPrice, 2) . " has been issued for your delivery.",
                    '/deliveries',
                    $deliveryRequest->customer_id
                );
            } catch (\Throwable $e) {
                Log::warning("Failed to create customer receipt notification: " . $e->getMessage());
            }
        }

        try {
            AppNotification::notify(
                'collection_receipt',
                "Collection Receipt Issued (#DLV{$paddedId})",
                "Official Collection Receipt {$receiptNo} for ₱" . number_format($totalPrice, 2) . " was automatically issued upon delivery completion.",
                '/delivery'
            );
        } catch (\Throwable $e) {}

        // 2. Email Official Collection Receipt to Customer
        $customer = $deliveryRequest?->customer;
        if ($customer && !empty($customer->email)) {
            try {
                $cargoName = e($deliveryRequest->item_name ?? $deliveryRequest->cargo_type ?? 'Cargo Shipment');
                $pickup = e($deliveryRequest->pickup_address ?? 'Origin');
                $dropoff = e($deliveryRequest->dropoff_address ?? 'Destination');
                $formattedAmount = number_format($totalPrice, 2);
                $driverName = e($delivery->driver?->user?->full_name ?? 'Assigned Fleet Driver');
                $vehicleInfo = e($delivery->vehicle ? "{$delivery->vehicle->model} ({$delivery->vehicle->plate_number})" : 'HJY Fleet Vehicle');
                $issuedAt = now()->format('F j, Y, g:i A');
                $custName = e($customer->full_name ?? $customer->username ?? 'Valued Customer');

                Mail::send([], [], function ($message) use (
                    $customer,
                    $receiptNo,
                    $custName,
                    $cargoName,
                    $pickup,
                    $dropoff,
                    $formattedAmount,
                    $paymentMode,
                    $driverName,
                    $vehicleInfo,
                    $issuedAt,
                    $paddedId
                ) {
                    $message->to($customer->email)
                        ->subject("Official Collection Receipt [{$receiptNo}] - Delivery #DLV{$paddedId}")
                        ->html("
                            <div style='font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 32px 24px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff; color: #1e293b;'>
                                <div style='text-align: center; border-bottom: 2px solid #0f766e; padding-bottom: 20px; margin-bottom: 24px;'>
                                    <h2 style='color: #0f172a; margin: 0; font-size: 24px; font-weight: 800; letter-spacing: -0.5px;'>HJY TRUCKING SERVICES</h2>
                                    <p style='color: #0f766e; font-size: 13px; font-weight: 700; margin: 6px 0 0; text-transform: uppercase; letter-spacing: 1px;'>Official Collection Receipt</p>
                                </div>

                                <div style='background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 18px; margin-bottom: 24px;'>
                                    <div style='margin-bottom: 8px;'>
                                        <span style='color: #64748b; font-size: 13px;'>Receipt No: </span>
                                        <strong style='color: #0f172a; font-size: 14px; font-family: monospace;'>{$receiptNo}</strong>
                                    </div>
                                    <div style='margin-bottom: 8px;'>
                                        <span style='color: #64748b; font-size: 13px;'>Date Issued: </span>
                                        <span style='color: #334155; font-size: 13px; font-weight: 600;'>{$issuedAt}</span>
                                    </div>
                                    <div style='margin-bottom: 8px;'>
                                        <span style='color: #64748b; font-size: 13px;'>Delivery Reference: </span>
                                        <span style='color: #2563eb; font-size: 13px; font-weight: 700;'>#DLV{$paddedId}</span>
                                    </div>
                                    <div>
                                        <span style='color: #64748b; font-size: 13px;'>Billed To: </span>
                                        <strong style='color: #0f172a; font-size: 13px;'>{$custName}</strong>
                                    </div>
                                </div>

                                <h3 style='font-size: 14px; font-weight: 700; color: #475569; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px;'>Shipment &amp; Delivery Summary</h3>
                                <table style='width: 100%; border-collapse: collapse; margin-bottom: 24px; font-size: 13.5px;'>
                                    <tr style='border-bottom: 1px solid #f1f5f9;'>
                                        <td style='padding: 8px 0; color: #64748b;'>Cargo Item:</td>
                                        <td style='padding: 8px 0; font-weight: 600; text-align: right;'>{$cargoName}</td>
                                    </tr>
                                    <tr style='border-bottom: 1px solid #f1f5f9;'>
                                        <td style='padding: 8px 0; color: #64748b;'>Origin:</td>
                                        <td style='padding: 8px 0; text-align: right; color: #334155;'>{$pickup}</td>
                                    </tr>
                                    <tr style='border-bottom: 1px solid #f1f5f9;'>
                                        <td style='padding: 8px 0; color: #64748b;'>Destination:</td>
                                        <td style='padding: 8px 0; text-align: right; color: #334155;'>{$dropoff}</td>
                                    </tr>
                                    <tr style='border-bottom: 1px solid #f1f5f9;'>
                                        <td style='padding: 8px 0; color: #64748b;'>Delivered By:</td>
                                        <td style='padding: 8px 0; text-align: right;'>{$driverName} ({$vehicleInfo})</td>
                                    </tr>
                                    <tr style='border-bottom: 1px solid #f1f5f9;'>
                                        <td style='padding: 8px 0; color: #64748b;'>Payment Mode:</td>
                                        <td style='padding: 8px 0; font-weight: 600; text-align: right;'>{$paymentMode}</td>
                                    </tr>
                                </table>

                                <div style='background-color: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 10px; padding: 18px 20px; margin-bottom: 24px;'>
                                    <div style='font-size: 11px; font-weight: 700; color: #047857; text-transform: uppercase;'>Total Amount Collected</div>
                                    <div style='font-size: 24px; font-weight: 800; color: #065f46; margin-top: 4px;'>
                                        ₱{$formattedAmount}
                                    </div>
                                    <div style='font-size: 12px; color: #065f46; margin-top: 2px;'>Status: Fully Settled &amp; Verified</div>
                                </div>

                                <div style='font-size: 12px; color: #94a3b8; text-align: center; line-height: 1.6; border-top: 1px solid #e2e8f0; padding-top: 20px;'>
                                    <p style='margin: 0 0 4px;'>This is an official system-generated Collection Receipt issued upon completion of delivery.</p>
                                    <p style='margin: 0;'>Thank you for choosing <strong>HJY Trucking Services</strong>. For any inquiries, please contact dispatch support.</p>
                                </div>
                            </div>
                        ");
                });
            } catch (\Throwable $e) {
                Log::warning("Collection receipt email failed to send: " . $e->getMessage());
            }
        }

        try {
            \App\Events\DeliveryUpdated::dispatch($delivery);
        } catch (\Throwable $e) {}
    }

    /*
    |--------------------------------------------------------------------------
    | CANCEL DELIVERY DUE TO ACCIDENT / INCIDENT (CUSTOMER OR STAFF)
    |--------------------------------------------------------------------------
    */
    public function cancelOnAccident(Request $request, Delivery $delivery)
    {
        $user = $request->user();
        $deliveryRequest = $delivery->request;

        if ($user && $user->role && strcasecmp($user->role->role_name, 'Customer') === 0) {
            if ($deliveryRequest && $deliveryRequest->customer_id !== $user->user_id) {
                return response()->json(['message' => 'Unauthorized to cancel this delivery.'], 403);
            }
        }

        $validated = $request->validate([
            'cancellation_reason' => 'nullable|string|max:1000',
        ]);

        $reason = $validated['cancellation_reason'] ?: 'Cancelled by customer due to delivery accident/incident.';

        $delivery->update([
            'status' => 'cancelled',
            'cancellation_reason' => $reason,
            'cancelled_by' => $user?->user_id,
            'end_time' => now(),
        ]);

        if ($deliveryRequest) {
            $deliveryRequest->update([
                'status' => 'cancelled',
                'cancellation_reason' => $reason,
            ]);
        }

        $incident = IncidentReport::where('delivery_id', $delivery->delivery_id)->latest('incident_id')->first();
        if ($incident) {
            $incident->update([
                'refund_status' => $incident->refund_status ?: 'pending_review',
                'refund_reason' => $incident->refund_reason ?: 'Delivery cancelled due to accident: ' . $reason,
                'refund_amount' => $incident->refund_amount ?: ($delivery->trip_cost ?: $deliveryRequest?->total_price ?: 0),
            ]);
        }

        $delCode = 'DLV' . str_pad($delivery->delivery_id, 4, '0', STR_PAD_LEFT);
        AppNotification::notify(
            'delivery',
            'Delivery Cancelled (Accident)',
            "Delivery #{$delCode} has been cancelled due to accident/incident.",
            '/delivery'
        );

        try {
            \App\Events\DeliveryUpdated::dispatch($delivery);
        } catch (\Throwable $e) {}

        return response()->json([
            'message' => 'Delivery cancelled successfully.',
            'delivery' => $delivery->fresh()->load(['request.customer', 'driver.user', 'vehicle']),
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | RETURN TRUCK TO HQ DUE TO CUSTOMER NO-SHOW / UNREACHABLE (ADMIN / STAFF)
    |--------------------------------------------------------------------------
    */
    public function returnToHqOnNoShow(Request $request, Delivery $delivery)
    {
        if (in_array($delivery->status, ['completed', 'cancelled', 'rejected', 'returning_to_hq'], true)) {
            return response()->json([
                'message' => "Delivery cannot be switched to Return to HQ from status '{$delivery->status}'.",
            ], 422);
        }

        $validated = $request->validate([
            'notes' => 'nullable|string|max:1000',
        ]);

        $wasLoaded = in_array($delivery->status, ['loading_cargo', 'out_for_delivery', 'arrived_dropoff', 'unloading_cargo'], true);
        $notes = trim((string) ($validated['notes'] ?? ''));
        $resolutionNote = $notes !== ''
            ? $notes
            : ($wasLoaded
                ? 'Customer/receiver unreachable at drop-off. Truck instructed to return cargo safely to HJY HQ warehouse for holding/redelivery.'
                : 'Customer/contact person no-show at pickup location. Truck instructed to return to HJY HQ.');

        $this->setDeliveryStatus($delivery, 'returning_to_hq');

        // Resolve any open customer_no_show incident on this delivery
        IncidentReport::where('delivery_id', $delivery->delivery_id)
            ->where('status', '!=', 'resolved')
            ->where(function ($q) {
                $q->where('incident_type', 'customer_no_show')
                    ->orWhereJsonContains('incident_types', 'customer_no_show');
            })
            ->update([
                'status' => 'resolved',
                'resolved_by' => $request->user()?->user_id,
                'resolved_at' => now(),
                'resolution_action' => 'return_to_hq_no_show',
                'resolution_notes' => $resolutionNote,
            ]);

        $delivery->loadMissing(['request.customer', 'driver.user', 'vehicle']);
        $delCode = 'DLV' . str_pad($delivery->delivery_id, 4, '0', STR_PAD_LEFT);
        $customerEmail = $delivery->request?->customer?->email;

        if (!empty($customerEmail)) {
            try {
                $customerName = e($delivery->request->customer->full_name ?: 'Valued Customer');
                $safeNote = e($resolutionNote);
                $subject = $wasLoaded
                    ? "HJY Trucking - Cargo Returning to HQ Warehouse (Receiver Unreachable · #{$delCode})"
                    : "HJY Trucking - Truck Returning to HQ (Pickup No-Show · #{$delCode})";

                Mail::send([], [], function ($message) use ($customerEmail, $subject, $customerName, $delCode, $safeNote) {
                    $message->to($customerEmail)
                        ->subject($subject)
                        ->html("
                            <div style='font-family: -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; padding: 28px 24px; border: 1px solid #e2e8f0; border-radius: 14px; background-color: #ffffff;'>
                                <div style='text-align: center; margin-bottom: 20px; padding-bottom: 14px; border-bottom: 2px solid #d97706;'>
                                    <h2 style='color: #b91c1c; margin: 0; font-size: 21px; font-weight: 800;'>HJY TRUCKING SERVICES</h2>
                                    <p style='color: #b45309; font-size: 12px; margin: 4px 0 0; font-weight: 700;'>CUSTOMER NO-SHOW UPDATE &bull; #{$delCode}</p>
                                </div>
                                <p style='color: #1e293b; font-size: 15px;'>Hello <strong>{$customerName}</strong>,</p>
                                <p style='color: #334155; font-size: 14px; line-height: 1.6;'>{$safeNote}</p>
                                <p style='color: #475569; font-size: 13.5px; line-height: 1.6;'>Please contact HJY Trucking dispatch to arrange rescheduling or cargo claim/redelivery.</p>
                                <hr style='border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;'>
                                <p style='color: #94a3b8; font-size: 11.5px; text-align: center; margin: 0;'>HJY Trucking Services &bull; Cagayan de Oro City, Mindanao, Philippines</p>
                            </div>
                        ");
                });
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('Failed sending no-show return-to-HQ email: ' . $e->getMessage());
            }
        }

        return response()->json([
            'message' => $wasLoaded
                ? "Delivery #{$delCode} switched to Returning to HQ (Cargo Onboard for Warehouse Holding)."
                : "Delivery #{$delCode} switched to Returning to HQ due to Customer No-Show.",
            'delivery' => $delivery->fresh()->load(['request.customer', 'driver.user', 'vehicle', 'incidents']),
        ]);
    }

    /*
    |--------------------------------------------------------------------------
    | DELETE DELIVERY
    |--------------------------------------------------------------------------
    */

    public function destroy(Delivery $delivery)
    {
        $delivery->delete();

        return response()->json([
            'message' => 'Delivery deleted successfully.'
        ]);
    }
}
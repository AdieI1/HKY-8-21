<?php

namespace App\Http\Controllers;

use App\Models\Vehicle;
use App\Models\VehicleCompliancePermit;
use App\Services\SystemRuleEvaluator;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;

class VehicleCompliancePermitController extends Controller
{
    public function index(Request $request)
    {
        $query = VehicleCompliancePermit::with('vehicle')->orderByRaw('expiry_date IS NULL, expiry_date ASC');

        if ($request->filled('vehicle_id')) {
            $query->where('vehicle_id', $request->input('vehicle_id'));
        }
        if ($request->filled('permit_category')) {
            $query->where('permit_category', $request->input('permit_category'));
        }

        return $query->get();
    }

    public function forVehicle(Vehicle $vehicle)
    {
        return $vehicle->compliancePermits()
            ->orderByRaw('expiry_date IS NULL, expiry_date ASC')
            ->get();
    }

    public function store(Request $request)
    {
        $validated = $request->validate([
            'vehicle_id' => 'required|exists:vehicles,vehicle_id',
            'permit_category' => 'required|string|max:60',
            'permit_name' => 'required|string|max:150',
            'permit_number' => 'nullable|string|max:100',
            'issuing_agency' => 'nullable|string|max:120',
            'issue_date' => 'nullable|date',
            'expiry_date' => 'nullable|date|after_or_equal:issue_date',
            'status' => 'nullable|in:active,pending_renewal,expired,revoked',
            'document_file' => 'nullable|file|mimes:jpeg,png,jpg,webp,pdf|max:10240',
            'notes' => 'nullable|string|max:1000',
        ]);

        if ($request->hasFile('document_file')) {
            $validated['document_file'] = $request->file('document_file')->store('vehicles/permits', 'public');
        }

        if (!isset($validated['status'])) {
            $validated['status'] = 'active';
        }

        $permit = VehicleCompliancePermit::create($validated);
        SystemRuleEvaluator::resetThrottle();

        return response()->json($permit->load('vehicle'), 201);
    }

    public function update(Request $request, VehicleCompliancePermit $vehicleCompliancePermit)
    {
        $validated = $request->validate([
            'permit_category' => 'sometimes|string|max:60',
            'permit_name' => 'sometimes|string|max:150',
            'permit_number' => 'nullable|string|max:100',
            'issuing_agency' => 'nullable|string|max:120',
            'issue_date' => 'nullable|date',
            'expiry_date' => 'nullable|date',
            'status' => 'nullable|in:active,pending_renewal,expired,revoked',
            'document_file' => 'nullable|file|mimes:jpeg,png,jpg,webp,pdf|max:10240',
            'notes' => 'nullable|string|max:1000',
        ]);

        if ($request->hasFile('document_file')) {
            if ($vehicleCompliancePermit->document_file) {
                Storage::disk('public')->delete($vehicleCompliancePermit->document_file);
            }
            $validated['document_file'] = $request->file('document_file')->store('vehicles/permits', 'public');
        }

        $vehicleCompliancePermit->update($validated);
        SystemRuleEvaluator::resetThrottle();

        return $vehicleCompliancePermit->fresh()->load('vehicle');
    }

    public function destroy(VehicleCompliancePermit $vehicleCompliancePermit)
    {
        if ($vehicleCompliancePermit->document_file) {
            Storage::disk('public')->delete($vehicleCompliancePermit->document_file);
        }

        $vehicleCompliancePermit->delete();
        SystemRuleEvaluator::resetThrottle();

        return response()->json(['message' => 'Compliance permit deleted successfully.']);
    }
}

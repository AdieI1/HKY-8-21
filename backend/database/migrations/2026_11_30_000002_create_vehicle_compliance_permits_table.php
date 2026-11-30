<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('vehicle_compliance_permits')) {
            Schema::create('vehicle_compliance_permits', function (Blueprint $table) {
                $table->id('compliance_permit_id');
                $table->foreignId('vehicle_id')
                    ->constrained('vehicles', 'vehicle_id')
                    ->cascadeOnUpdate()
                    ->cascadeOnDelete();
                $table->string('permit_category', 60)->default('OTHER'); // PTO, PPA, TPL, LTFRB_CPC, DENR, LGU_TRUCK_BAN, HAZMAT, SPECIAL_CARGO, EMISSION, OTHER
                $table->string('permit_name', 150);
                $table->string('permit_number', 100)->nullable();
                $table->string('issuing_agency', 120)->nullable();
                $table->date('issue_date')->nullable();
                $table->date('expiry_date')->nullable();
                $table->string('status', 30)->default('active'); // active, pending_renewal, expired, revoked
                $table->string('document_file')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('vehicle_compliance_permits');
    }
};

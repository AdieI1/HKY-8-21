<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('delivery_requests', function (Blueprint $table) {
            if (!Schema::hasColumn('delivery_requests', 'driver_notes')) {
                $table->text('driver_notes')->nullable()->after('receiver_phone');
            }
            if (!Schema::hasColumn('delivery_requests', 'location_photo_path')) {
                $table->string('location_photo_path')->nullable()->after('driver_notes');
            }
        });
    }

    public function down(): void
    {
        Schema::table('delivery_requests', function (Blueprint $table) {
            if (Schema::hasColumn('delivery_requests', 'location_photo_path')) {
                $table->dropColumn('location_photo_path');
            }
            if (Schema::hasColumn('delivery_requests', 'driver_notes')) {
                $table->dropColumn('driver_notes');
            }
        });
    }
};

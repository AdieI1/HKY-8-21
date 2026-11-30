<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('vehicles', function (Blueprint $table) {
            // Objective 2: Comprehensive unified vehicle profile & ownership documentation
            if (!Schema::hasColumn('vehicles', 'vehicle_name')) {
                $table->string('vehicle_name', 150)->nullable()->after('plate_number');
            }
            if (!Schema::hasColumn('vehicles', 'trim_type')) {
                $table->string('trim_type', 100)->nullable()->after('model');
            }
            if (!Schema::hasColumn('vehicles', 'ownership_type')) {
                $table->string('ownership_type', 60)->nullable()->after('condition');
            }
            if (!Schema::hasColumn('vehicles', 'registered_owner_name')) {
                $table->string('registered_owner_name', 150)->nullable()->after('ownership_type');
            }
            if (!Schema::hasColumn('vehicles', 'acquisition_date')) {
                $table->date('acquisition_date')->nullable()->after('registered_owner_name');
            }
            if (!Schema::hasColumn('vehicles', 'ownership_document_file')) {
                $table->string('ownership_document_file')->nullable()->after('acquisition_date');
            }

            // Objective 1: Dedicated TPL Insurance, PTO Permit, PPA Permit, and Emission Expiry
            if (!Schema::hasColumn('vehicles', 'tpl_provider')) {
                $table->string('tpl_provider', 150)->nullable()->after('insurance_policy_file');
            }
            if (!Schema::hasColumn('vehicles', 'tpl_policy_number')) {
                $table->string('tpl_policy_number', 60)->nullable()->after('tpl_provider');
            }
            if (!Schema::hasColumn('vehicles', 'tpl_valid_from')) {
                $table->date('tpl_valid_from')->nullable()->after('tpl_policy_number');
            }
            if (!Schema::hasColumn('vehicles', 'tpl_valid_until')) {
                $table->date('tpl_valid_until')->nullable()->after('tpl_valid_from');
            }
            if (!Schema::hasColumn('vehicles', 'tpl_document_file')) {
                $table->string('tpl_document_file')->nullable()->after('tpl_valid_until');
            }

            if (!Schema::hasColumn('vehicles', 'pto_permit_number')) {
                $table->string('pto_permit_number', 80)->nullable()->after('tpl_document_file');
            }
            if (!Schema::hasColumn('vehicles', 'pto_issued_date')) {
                $table->date('pto_issued_date')->nullable()->after('pto_permit_number');
            }
            if (!Schema::hasColumn('vehicles', 'pto_expiry_date')) {
                $table->date('pto_expiry_date')->nullable()->after('pto_issued_date');
            }
            if (!Schema::hasColumn('vehicles', 'pto_document_file')) {
                $table->string('pto_document_file')->nullable()->after('pto_expiry_date');
            }

            if (!Schema::hasColumn('vehicles', 'ppa_permit_number')) {
                $table->string('ppa_permit_number', 80)->nullable()->after('pto_document_file');
            }
            if (!Schema::hasColumn('vehicles', 'ppa_issued_date')) {
                $table->date('ppa_issued_date')->nullable()->after('ppa_permit_number');
            }
            if (!Schema::hasColumn('vehicles', 'ppa_expiry_date')) {
                $table->date('ppa_expiry_date')->nullable()->after('ppa_issued_date');
            }
            if (!Schema::hasColumn('vehicles', 'ppa_document_file')) {
                $table->string('ppa_document_file')->nullable()->after('ppa_expiry_date');
            }

            if (!Schema::hasColumn('vehicles', 'emission_expiry_date')) {
                $table->date('emission_expiry_date')->nullable()->after('emission_date');
            }
        });
    }

    public function down(): void
    {
        Schema::table('vehicles', function (Blueprint $table) {
            $cols = [
                'vehicle_name',
                'trim_type',
                'ownership_type',
                'registered_owner_name',
                'acquisition_date',
                'ownership_document_file',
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
                'emission_expiry_date',
            ];
            $existing = array_filter($cols, fn ($c) => Schema::hasColumn('vehicles', $c));
            if (!empty($existing)) {
                $table->dropColumn($existing);
            }
        });
    }
};

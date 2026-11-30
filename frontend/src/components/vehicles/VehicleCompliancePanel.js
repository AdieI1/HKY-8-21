export const OWNERSHIP_TYPES = [
  'Company-Owned',
  'Financed / Mortgaged',
  'Leased / Fleet Rental',
  'Subcontracted / Partner Unit',
];

function formatShortDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
}

export function getRenewalBadge(dateStr) {
  if (!dateStr) {
    return {
      status: 'missing',
      label: 'Not Set',
      sub: '',
      bg: '#F1F5F9',
      color: '#64748B',
      border: '#CBD5E1',
      days: null,
    };
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const exp = new Date(dateStr);
  if (isNaN(exp.getTime())) {
    return {
      status: 'missing',
      label: 'Invalid',
      sub: '',
      bg: '#F1F5F9',
      color: '#64748B',
      border: '#CBD5E1',
      days: null,
    };
  }
  exp.setHours(0, 0, 0, 0);
  const days = Math.round((exp.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

  if (days <= 0) {
    return {
      status: 'expired',
      label: `EXPIRED (${formatShortDate(dateStr)})`,
      sub: '',
      bg: '#FEF2F2',
      color: '#991B1B',
      border: '#FCA5A5',
      days,
    };
  }
  if (days <= 7) {
    return {
      status: 'one_week',
      label: `1-WK REMINDER · ${days}d left (${formatShortDate(dateStr)})`,
      sub: '',
      bg: '#FEF2F2',
      color: '#DC2626',
      border: '#FCA5A5',
      days,
    };
  }
  if (days <= 30) {
    return {
      status: 'one_month',
      label: `1-MO REMINDER · ${days}d left (${formatShortDate(dateStr)})`,
      sub: '',
      bg: '#FFFBEB',
      color: '#B45309',
      border: '#FCD34D',
      days,
    };
  }
  return {
    status: 'valid',
    label: `Valid until ${formatShortDate(dateStr)}`,
    sub: `${days}d left`,
    bg: '#ECFDF5',
    color: '#047857',
    border: '#A7F3D0',
    days,
  };
}

function StatusPill({ dateStr, permitNo }) {
  const b = getRenewalBadge(dateStr);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {permitNo && (
        <span style={{ fontSize: 12, color: '#334155', fontFamily: 'monospace', fontWeight: 600 }}>
          Permit No.: {permitNo}
        </span>
      )}
      <span
        style={{
          display: 'inline-block',
          width: 'fit-content',
          padding: '2px 8px',
          borderRadius: 6,
          fontSize: 11,
          fontWeight: 700,
          background: b.bg,
          color: b.color,
          border: `1px solid ${b.border}`,
          whiteSpace: 'nowrap',
        }}
      >
        {b.label}
      </span>
    </div>
  );
}

/**
 * Inside Vehicle Details Modal: Clean 2-card row for
 * Truck Ownership Documentation & PTO / PPA Trucking Permits
 */
export function VehiclePermitsSection({ vehicle, onViewDoc }) {
  if (!vehicle) return null;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
      {/* Card 1: Ownership Documentation */}
      <div style={{ background: '#f8fafc', padding: 18, borderRadius: 10, border: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
        <div>
          <h4 style={{ margin: '0 0 14px', color: '#c53030', fontSize: 16, fontWeight: 700, borderBottom: '1px solid #e2e8f0', paddingBottom: 8 }}>
            <i className="fas fa-file-signature" style={{ marginRight: 6 }}></i>Ownership Documentation
          </h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontWeight: 600, color: '#1e293b' }}>Ownership Type</span>
              <span style={{ color: '#475569' }}>{vehicle.ownership_type || 'Company-Owned'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontWeight: 600, color: '#1e293b' }}>Registered Owner</span>
              <span style={{ color: '#475569', textAlign: 'right' }}>{vehicle.registered_owner_name || '—'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontWeight: 600, color: '#1e293b' }}>Acquisition Date</span>
              <span style={{ color: '#475569' }}>{formatShortDate(vehicle.acquisition_date)}</span>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onViewDoc('Truck Ownership Documentation', vehicle.ownership_document_url, vehicle)}
          style={{
            marginTop: 18,
            width: '100%',
            padding: '9px 16px',
            border: '1.5px solid #dc2626',
            borderRadius: 8,
            background: '#fff',
            color: '#dc2626',
            fontWeight: 600,
            fontSize: 13,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
          }}
        >
          <i className="far fa-file-alt"></i>
          {vehicle.ownership_document_url ? 'View Ownership Document' : 'No File Uploaded'}
        </button>
      </div>

      {/* Card 2: PTO & PPA Permits */}
      <div style={{ background: '#f8fafc', padding: 18, borderRadius: 10, border: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
        <div>
          <h4 style={{ margin: '0 0 14px', color: '#c53030', fontSize: 16, fontWeight: 700, borderBottom: '1px solid #e2e8f0', paddingBottom: 8 }}>
            <i className="fas fa-stamp" style={{ marginRight: 6 }}></i>PTO &amp; PPA Permits
          </h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <strong style={{ color: '#0f172a', fontSize: 13 }}>PTO Permit (Permit to Operate)</strong>
                {vehicle.pto_document_url ? (
                  <button
                    type="button"
                    onClick={() => onViewDoc('PTO Permit', vehicle.pto_document_url, vehicle)}
                    style={{ background: 'none', border: 'none', color: '#2563eb', fontSize: 12, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                  >
                    View File
                  </button>
                ) : (
                  <span style={{ fontSize: 11.5, color: '#94a3b8', fontWeight: 600 }}>Not Uploaded</span>
                )}
              </div>
              <StatusPill dateStr={vehicle.pto_expiry_date} permitNo={vehicle.pto_permit_number} />
            </div>

            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <strong style={{ color: '#0f172a', fontSize: 13 }}>PPA Permit (Port Authority)</strong>
                {vehicle.ppa_document_url ? (
                  <button
                    type="button"
                    onClick={() => onViewDoc('PPA Permit', vehicle.ppa_document_url, vehicle)}
                    style={{ background: 'none', border: 'none', color: '#2563eb', fontSize: 12, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                  >
                    View File
                  </button>
                ) : (
                  <span style={{ fontSize: 11.5, color: '#94a3b8', fontWeight: 600 }}>Not Uploaded</span>
                )}
              </div>
              <StatusPill dateStr={vehicle.ppa_expiry_date} permitNo={vehicle.ppa_permit_number} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

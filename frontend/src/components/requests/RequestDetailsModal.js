import React from 'react';

export default function RequestDetailsModal({
  selectedRequest,
  vipInfo = null,
  closeDetails,
  approveRequest,
  approving,
  formatDate,
  formatMoney,
  requestCode,
  isOverdue,
}) {
  if (!selectedRequest) return null;

  const overdue = isOverdue(selectedRequest);
  const receiptUrl = selectedRequest.payment_receipt_url ||
    (selectedRequest.payment_receipt_path ? `http://localhost:8000/storage/${selectedRequest.payment_receipt_path}` : null);

  return (
    <div
      className="modal request-modal"
      style={{ display: 'flex', position: 'fixed', inset: 0, alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.5)', zIndex: 1000, padding: 20 }}
    >
      <div className="modal-content request-modal-content" style={{ width: '100%', maxWidth: 800, maxHeight: '90vh', overflowY: 'auto', background: '#fff', borderRadius: 10 }}>
        <div className="request-modal-header">
          <h2>DELIVERY REQUEST DETAILS</h2>
          <button className="btn-close" onClick={closeDetails}>&times;</button>
        </div>
        <div className="request-modal-body" style={{ padding: 20 }}>
          {selectedRequest.status === 'approved' && (
            <div style={{
              margin: '0 0 16px 0',
              padding: '12px 16px',
              background: '#F0FDF4',
              border: '1px solid #BBF7D0',
              borderRadius: 8,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}>
              <div style={{
                width: 38,
                height: 38,
                borderRadius: '50%',
                background: '#DCFCE7',
                color: '#16A34A',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 18,
                flexShrink: 0,
              }}>
                <i className="fas fa-check-circle"></i>
              </div>
              <div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#166534', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span>Approved by {selectedRequest.approver?.full_name || 'Admin'}</span>
                  <span style={{
                    fontSize: 11,
                    fontWeight: 600,
                    background: '#DCFCE7',
                    color: '#15803D',
                    padding: '2px 8px',
                    borderRadius: 12,
                    border: '1px solid #86EFAC',
                  }}>
                    {selectedRequest.approver?.role?.role_name || 'Staff'}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: '#15803D', marginTop: 2 }}>
                  <i className="far fa-clock" style={{ marginRight: 4 }}></i>
                  {selectedRequest.approved_at
                    ? `Approved on ${new Date(selectedRequest.approved_at).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' })} at ${new Date(selectedRequest.approved_at).toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit' })}`
                    : `Approved on ${formatDate(selectedRequest.updated_at || selectedRequest.created_at)}`}
                </div>
              </div>
            </div>
          )}

          <div className="request-info-grid">
            <div className="request-left">
              <div className="request-info-item">
                <span className="request-label">Request ID:</span>
                <span className="request-value">{requestCode(selectedRequest.request_id, true)}</span>
              </div>
              <div className="request-info-item">
                <span className="request-label">Customer Name:</span>
                <span className="request-value" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span>{selectedRequest.customer?.full_name || '—'}</span>
                  {vipInfo && (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '2px 8px',
                        borderRadius: 999,
                        fontSize: 11,
                        fontWeight: 700,
                        background: '#FEF3C7',
                        color: '#B45309',
                        border: '1px solid #FDE68A',
                      }}
                    >
                      <i className="fas fa-crown" style={{ fontSize: 10 }}></i> VIP (Rank #{vipInfo.rank})
                    </span>
                  )}
                </span>
              </div>
              <div className="receipt-section">
                <span className="receipt-label">Receipt:</span>
                <div className="receipt-image" style={{ color: '#888', fontSize: 13, padding: 12, border: '1px dashed #ccc', borderRadius: 6 }}>
                  {receiptUrl ? (
                    <a href={receiptUrl} target="_blank" rel="noreferrer" title="Click to view full receipt">
                      <img src={receiptUrl} alt="Bank Transfer Receipt" style={{ maxWidth: '100%', maxHeight: 220, borderRadius: 6, objectFit: 'contain' }} />
                    </a>
                  ) : (
                    'No receipt uploaded.'
                  )}
                </div>
              </div>

              <div className="permit-section" style={{ marginTop: 14 }}>
                <span className="receipt-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4, fontWeight: 600, color: '#334155' }}>
                  <span><i className="fas fa-certificate" style={{ color: '#0284C7', marginRight: 6 }}></i> Item Delivery Permit:</span>
                  {selectedRequest.item_permit_url && (
                    <span style={{ fontSize: 11, color: '#15803D', fontWeight: 600 }}>Attached</span>
                  )}
                </span>
                <div style={{ padding: 10, border: '1px solid #E2E8F0', borderRadius: 6, background: '#F8FAFC' }}>
                  {selectedRequest.item_permit_url ? (
                    (() => {
                      const permitUrl = String(selectedRequest.item_permit_url);
                      const cleanPath = permitUrl.split('?')[0].toLowerCase();
                      const isPdf = cleanPath.endsWith('.pdf') || permitUrl.toLowerCase().startsWith('data:application/pdf');
                      const isImg =
                        permitUrl.toLowerCase().startsWith('data:image/') ||
                        /\.(png|jpe?g|webp|gif|bmp|svg)$/.test(cleanPath);
                      return (
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 600, color: '#0369A1', marginBottom: 6 }}>
                            {selectedRequest.item_permit_type || 'Cargo Quarantine Clearance'}
                          </div>
                          {isImg ? (
                            <a href={permitUrl} target="_blank" rel="noreferrer" title="Click to view full permit document">
                              <img
                                src={permitUrl}
                                alt="Item Delivery Permit"
                                style={{ maxWidth: '100%', maxHeight: 150, borderRadius: 6, objectFit: 'contain', background: '#fff', border: '1px solid #CBD5E1' }}
                              />
                            </a>
                          ) : isPdf ? (
                            <iframe
                              src={permitUrl}
                              title="Item Delivery Permit PDF"
                              style={{ width: '100%', height: 190, borderRadius: 6, border: '1px solid #CBD5E1', background: '#fff' }}
                            />
                          ) : (
                            <div style={{ padding: '10px 12px', borderRadius: 6, background: '#fff', border: '1px solid #CBD5E1', display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: '#1E293B', fontWeight: 600 }}>
                              <i className="fas fa-file-alt" style={{ color: '#0284C7', fontSize: 18 }}></i>
                              <span>{permitUrl.split('?')[0].split('/').pop() || 'Attached Permit Document'}</span>
                            </div>
                          )}
                          <div style={{ fontSize: 11.5, marginTop: 6, textAlign: 'center' }}>
                            <a href={permitUrl} target="_blank" rel="noreferrer" style={{ color: '#0284C7', fontWeight: 600, textDecoration: 'none' }}>
                              <i className="fas fa-arrow-up-right-from-square" style={{ marginRight: 4 }}></i>
                              Open / Download Permit Soft Copy
                            </a>
                          </div>
                        </div>
                      );
                    })()
                  ) : (
                    <div style={{ color: '#888', fontSize: 12 }}>
                      No commodity quarantine permit attached. (Standard cargo)
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="request-right">
              <div className="request-info-item"><span className="request-label">Contact Number:</span><span className="request-value">{selectedRequest.customer?.phone || '—'}</span></div>
              <div className="request-info-item"><span className="request-label">Date requested:</span><span className="request-value">{formatDate(selectedRequest.created_at)}</span></div>
              <div className="request-info-item">
                <span className="request-label">Delivery Schedule:</span>
                <span className="request-value" style={{ fontWeight: (selectedRequest.is_scheduled || selectedRequest.scheduled_date) ? '600' : 'normal', color: (selectedRequest.is_scheduled || selectedRequest.scheduled_date) ? '#ea580c' : 'inherit' }}>
                  {(selectedRequest.is_scheduled || selectedRequest.scheduled_date)
                    ? `Scheduled: ${selectedRequest.scheduled_date ? formatDate(selectedRequest.scheduled_date) : 'Yes'} (${selectedRequest.scheduled_time_slot || 'Standard'})`
                    : 'Immediate Delivery (Deliver Now)'}
                </span>
              </div>
              <div className="request-info-item"><span className="request-label">Item name:</span><span className="request-value">{selectedRequest.item_name || '—'}</span></div>
              <div className="request-info-item"><span className="request-label">Cargo type:</span><span className="request-value">{selectedRequest.cargo_type || '—'}</span></div>
              <div className="request-info-item">
                <span className="request-label">Service Type:</span>
                <span className="request-value" style={{ fontWeight: '700', color: selectedRequest.service_type && selectedRequest.service_type !== 'standard' ? '#0284c7' : 'inherit' }}>
                  {selectedRequest.service_type === 'stuffing' ? 'Container Stuffing' : selectedRequest.service_type === 'pulling' ? 'Container Pull-Out / Pulling' : 'Standard Trucking Delivery'}
                </span>
              </div>
              {selectedRequest.container_number && (
                <div className="request-info-item">
                  <span className="request-label">Container Number:</span>
                  <span className="request-value" style={{ fontWeight: '600', color: '#0369a1' }}>{selectedRequest.container_number}</span>
                </div>
              )}
              {selectedRequest.seal_number && (
                <div className="request-info-item">
                  <span className="request-label">Seal Number:</span>
                  <span className="request-value" style={{ fontWeight: '600', color: '#0369a1' }}>{selectedRequest.seal_number}</span>
                </div>
              )}
              {selectedRequest.cancellation_reason && (
                <div className="request-info-item" style={{ background: '#fef2f2', padding: '6px 8px', borderRadius: '6px' }}>
                  <span className="request-label" style={{ color: '#b91c1c' }}>Cancellation Reason:</span>
                  <span className="request-value" style={{ color: '#991b1b', fontWeight: '600' }}>{selectedRequest.cancellation_reason}</span>
                </div>
              )}
              <div className="request-info-item">
                <span className="request-label">Cargo Fragility:</span>
                <span className={`request-value${selectedRequest.fragility === 'high' || selectedRequest.fragility === 'perishable' ? ' fragile' : ''}`}>
                  {({ low: 'Standard', medium: 'Fragile', high: 'Extremely Fragile', perishable: 'Perishable' })[selectedRequest.fragility] || (selectedRequest.fragility ? selectedRequest.fragility.charAt(0).toUpperCase() + selectedRequest.fragility.slice(1) : '—')}
                  {(selectedRequest.fragility === 'high' || selectedRequest.fragility === 'perishable') && <i className="fas fa-exclamation-triangle" style={{ marginLeft: 6 }}></i>}
                </span>
              </div>
              <div className="request-info-item"><span className="request-label">Cargo Weight:</span><span className="request-value">{selectedRequest.weight ? `${selectedRequest.weight} kg` : '—'}</span></div>
              <div className="request-info-item"><span className="request-label">Pickup location:</span><span className="request-value">{selectedRequest.pickup_address || '—'}</span></div>
              <div className="request-info-item"><span className="request-label">Drop off location:</span><span className="request-value">{selectedRequest.dropoff_address || '—'}</span></div>
              <div className="request-info-item">
                <span className="request-label">Receiver (Contact Person):</span>
                <span className="request-value" style={{ fontWeight: 600, color: '#1e293b' }}>
                  {selectedRequest.receiver_name ? (
                    <>
                      <span>{selectedRequest.receiver_name}</span>
                      {selectedRequest.receiver_phone && (
                        <span
                          style={{
                            marginLeft: '8px',
                            color: '#0284c7',
                            background: '#e0f2fe',
                            padding: '2px 8px',
                            borderRadius: '4px',
                            fontSize: '13px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                          }}
                        >
                          <i className="fas fa-phone-alt" style={{ fontSize: '11px' }}></i>
                          {selectedRequest.receiver_phone}
                        </span>
                      )}
                    </>
                  ) : (
                    selectedRequest.customer?.full_name || 'Same as Customer'
                  )}
                </span>
              </div>
              {(selectedRequest.driver_notes || selectedRequest.location_photo_url) && (
                <div
                  style={{
                    marginTop: '10px',
                    marginBottom: '10px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    background: '#fffbeb',
                    border: '1px solid #fcd34d',
                  }}
                >
                  <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#b45309', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <i className="fas fa-sticky-note"></i>
                    <span>Driver Notes &amp; Location Photo</span>
                  </div>
                  {selectedRequest.driver_notes && (
                    <div style={{ fontSize: '13px', color: '#451a03', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                      {selectedRequest.driver_notes}
                    </div>
                  )}
                  {selectedRequest.location_photo_url && (
                    <div style={{ marginTop: selectedRequest.driver_notes ? '8px' : '4px' }}>
                      <a
                        href={selectedRequest.location_photo_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ display: 'inline-block', textDecoration: 'none' }}
                      >
                        <img
                          src={selectedRequest.location_photo_url}
                          alt="Customer location landmark"
                          style={{
                            maxWidth: '100%',
                            maxHeight: '160px',
                            borderRadius: '6px',
                            border: '1px solid #fde68a',
                            display: 'block',
                            objectFit: 'cover',
                          }}
                        />
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', marginTop: '4px', fontSize: '11.5px', fontWeight: 700, color: '#1d4ed8' }}>
                          <i className="fas fa-external-link-alt"></i> Open full location photo
                        </span>
                      </a>
                    </div>
                  )}
                </div>
              )}
              <div className="request-info-item"><span className="request-label">Distance:</span><span className="request-value">{selectedRequest.distance_km ? `${selectedRequest.distance_km} km` : '—'}</span></div>
              {Number(selectedRequest.vip_voucher_amount || 0) > 0 && (
                <div className="request-info-item">
                  <span className="request-label">VIP Voucher:</span>
                  <span className="request-value" style={{ color: '#047857', fontWeight: 700 }}>
                    -{formatMoney(selectedRequest.vip_voucher_amount)}
                    {selectedRequest.vip_voucher_code ? ` (${selectedRequest.vip_voucher_code})` : ''}
                  </span>
                </div>
              )}
              <div className="request-info-item"><span className="request-label">Total Price:</span><span className="request-value price">{formatMoney(selectedRequest.total_price)}</span></div>
              {selectedRequest.payment_term === 'downpayment' ? (
                <>
                  <div className="request-info-item"><span className="request-label">Downpayment (50%):</span><span className="request-value price">{formatMoney((selectedRequest.total_price || 0) / 2)}</span></div>
                  <div className="request-info-item"><span className="request-label">Remaining Balance:</span><span className="request-value price">{formatMoney((selectedRequest.total_price || 0) / 2)}</span></div>
                </>
              ) : (
                <div className="request-info-item"><span className="request-label">Payment Term:</span><span className="request-value">Full Payment</span></div>
              )}
              <div className="request-info-item">
                <span className="request-label">Payment Method:</span>
                <span className="request-value">{selectedRequest.payment_method === 'cash' ? 'Pay in Cash' : 'Pay through Bank Transfer'}</span>
              </div>
              {selectedRequest.bank_name && (
                <div className="request-info-item"><span className="request-label">Bank Name:</span><span className="request-value">{selectedRequest.bank_name}</span></div>
              )}
              {selectedRequest.account_name && (
                <div className="request-info-item"><span className="request-label">Account Name:</span><span className="request-value">{selectedRequest.account_name}</span></div>
              )}
              {selectedRequest.account_number && (
                <div className="request-info-item"><span className="request-label">Account Number:</span><span className="request-value">{selectedRequest.account_number}</span></div>
              )}
            </div>
          </div>
          <div className="request-actions">
            {selectedRequest.status === 'pending' || overdue ? (
              <button className="btn-approve" onClick={approveRequest} disabled={approving}>
                {approving ? 'Approving...' : 'Approve'}
              </button>
            ) : selectedRequest.status === 'approved' ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#16A34A', fontWeight: 600, fontSize: 13 }}>
                <i className="fas fa-check"></i> Request is approved
              </div>
            ) : (
              <span style={{ color: '#888', textTransform: 'capitalize' }}>Status: {selectedRequest.status}</span>
            )}
            <button className="btn-cancel-request" onClick={closeDetails}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}

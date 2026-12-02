import { useState, useEffect, useCallback, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import api from '../api/api-client';
import ViewLocationMap from '../components/delivery/ViewLocationMap';
import NotificationBell from '../components/NotificationBell';
import reverb from '../utils/reverb';
import { computeTripSpeedMetrics } from '../utils/speedTelemetry';
import RescheduleProposalModal from '../components/delivery/RescheduleProposalModal';
import ReassignDriverModal from '../components/delivery/ReassignDriverModal';
import PostDeliveryMetricsPanel, { formatTripDuration, getFuelMetrics } from '../components/delivery/PostDeliveryMetricsPanel';

import TableSkeleton from '../components/TableSkeleton';
import DelayActionModal from '../components/delivery/DelayActionModal';
import CollectionReceiptModal from '../components/delivery/CollectionReceiptModal';
import CompletedDeliveryDetailsModal from '../components/delivery/CompletedDeliveryDetailsModal';
import InspectionActivitiesSection from '../components/delivery/InspectionActivitiesSection';

const STATUS_STEPS = [
  { key: 'pending', label: 'Pending Dispatch' },
  { key: 'assigned', label: 'Dispatched' },
  { key: 'accepted', label: 'On Route' },
  { key: 'arrived_pickup', label: 'Arrived at Pickup' },
  { key: 'loading_cargo', label: 'Loading Cargo' },
  { key: 'out_for_delivery', label: 'On Delivery' },
  { key: 'arrived_dropoff', label: 'Arrived at Drop-off' },
  { key: 'unloading_cargo', label: 'Unloading Cargo' },
  { key: 'returning_to_hq', label: 'Returning to HQ' },
  { key: 'arrived_hq', label: 'Awaiting Post-Trip Inspection' },
  { key: 'completed', label: 'Complete' },
];

export function getScheduledAppointmentMs(d) {
  const req = d?.request;
  if (!req?.scheduled_date && !req?.is_scheduled) return null;
  const dateStr = req.scheduled_date ? String(req.scheduled_date).slice(0, 10) : null;
  if (!dateStr) return null;

  const rawSlot = req.scheduled_time_slot || '';
  let timeStr = '08:00:00';
  const match = rawSlot.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (match) {
    let h = parseInt(match[1], 10);
    const m = match[2];
    const ampm = (match[3] || '').toUpperCase();
    if (ampm === 'PM' && h < 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
    timeStr = `${String(h).padStart(2, '0')}:${m}:00`;
  }
  const appt = new Date(`${dateStr}T${timeStr}`);
  return isNaN(appt.getTime()) ? new Date(`${dateStr}T08:00:00`).getTime() : appt.getTime();
}

export function getTargetEtaMs(d) {
  if (!d || typeof d !== 'object') return null;
  if (d.estimated_delivery_date) {
    const ms = new Date(d.estimated_delivery_date).getTime();
    if (!isNaN(ms)) return ms;
  }
  const durationDays = Number(d.estimated_duration_days) || 2;
  const scheduledMs = getScheduledAppointmentMs(d);
  if (scheduledMs) {
    return scheduledMs + durationDays * 86400000;
  }

  const baseTimeStr = d.start_time || d.trip_date || d.created_at;
  if (!baseTimeStr) return null;
  const baseMs = new Date(baseTimeStr).getTime();
  if (isNaN(baseMs)) return null;

  return baseMs + durationDays * 86400000;
}

export function isDeliveryDelayed(d) {
  if (!d || typeof d !== 'object') return false;
  if (d.status === 'completed' || d.status === 'rejected') return false;

  const isScheduled = Boolean(d.request?.is_scheduled || d.request?.scheduled_date);
  const scheduledMs = getScheduledAppointmentMs(d);

  // Future scheduled delivery is NEVER delayed before its scheduled time arrives
  if (isScheduled && scheduledMs && Date.now() < scheduledMs) {
    return false;
  }

  // 1. Stalled dispatch check:
  if (['assigned', 'accepted'].includes(d.status)) {
    if (isScheduled && scheduledMs) {
      if (Date.now() > scheduledMs) return true;
    } else if (d.start_time) {
      const diffHours = (Date.now() - new Date(d.start_time).getTime()) / 3600000;
      if (diffHours >= 3) return true;
    }
  }

  // 2. Ongoing transit exceeding estimated ETA (e.g. 2 days ETA, ongoing in 3 days)
  const targetEtaMs = getTargetEtaMs(d);
  if (targetEtaMs && Date.now() > targetEtaMs) {
    return true;
  }

  return d.is_delayed === true;
}

export function getDelayDetails(d) {
  if (!isDeliveryDelayed(d)) return null;

  const isScheduled = Boolean(d.request?.is_scheduled || d.request?.scheduled_date);
  const scheduledMs = getScheduledAppointmentMs(d);
  const targetEtaMs = getTargetEtaMs(d);
  let diffMs = 0;
  let isDispatchStalled = false;

  if (['assigned', 'accepted'].includes(d.status) && (!targetEtaMs || Date.now() <= targetEtaMs)) {
    isDispatchStalled = true;
    const baseMs = (isScheduled && scheduledMs) ? scheduledMs : (d.start_time ? new Date(d.start_time).getTime() : Date.now());
    diffMs = Math.max(0, Date.now() - baseMs);
  } else if (targetEtaMs) {
    diffMs = Math.max(0, Date.now() - targetEtaMs);
  } else if (d.start_time) {
    diffMs = Math.max(0, Date.now() - new Date(d.start_time).getTime());
  }

  const totalHours = Math.floor(diffMs / 3600000);
  const days = Math.floor(totalHours / 24);

  let durationText = '';
  if (days >= 1) {
    durationText = `${days} day${days > 1 ? 's' : ''} overdue`;
  } else if (totalHours >= 1) {
    durationText = `${totalHours} hr${totalHours > 1 ? 's' : ''} overdue`;
  } else {
    durationText = `${Math.max(1, Math.floor(diffMs / 60000))} mins overdue`;
  }

  const baseTimeStr = d.start_time || d.trip_date || d.created_at;
  const elapsedDays = baseTimeStr ? Math.max(1, Math.ceil((Date.now() - new Date(baseTimeStr).getTime()) / 86400000)) : 1;
  const etaDays = Number(d.estimated_duration_days) || 2;

  let targetEtaDateStr = '—';
  if (targetEtaMs) {
    const targetObj = new Date(targetEtaMs);
    targetEtaDateStr = targetObj.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  let dispatchedDateStr = '—';
  if (d.start_time) {
    const dateObj = new Date(d.start_time);
    dispatchedDateStr = dateObj.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  return {
    durationText,
    dispatchedDateStr,
    targetEtaDateStr,
    etaDays,
    elapsedDays,
    isDispatchStalled,
    delayReason: d.delay_reason || null,
    delayNotifiedAt: d.delay_notified_at || null,
    fullLabel: isDispatchStalled
      ? `${durationText} (Dispatched ${dispatchedDateStr})`
      : `${durationText} (ETA: ${etaDays}d, Elapsed: ${elapsedDays}d)`,
  };
}

export function isDeliveryBrokenDown(d) {
  if (!d || typeof d !== 'object') return false;
  if (d.status === 'completed' || d.status === 'rejected') return false;
  // If relief mission is already dispatched/active, it is handled and progressing
  if (d.is_relief) return false;
  if (d.vehicle?.status === 'broken') return true;
  if (Array.isArray(d.incidents) && d.incidents.some((inc) => 
    inc.status !== 'resolved' && inc.status !== 'relief_dispatched' && (
      (inc.incident_type || '').toLowerCase().includes('breakdown') ||
      (inc.incident_type || '').toLowerCase().includes('accident') ||
      (inc.incident_type || '').toLowerCase().includes('problem') ||
      (inc.incident_type || '').toLowerCase().includes('damage') ||
      (inc.incident_types || []).some((t) => t.includes('breakdown') || t.includes('accident'))
    )
  )) {
    return true;
  }
  return false;
}

export function getBreakdownDetails(d) {
  if (!isDeliveryBrokenDown(d)) return null;
  const activeIncident = (d.incidents || []).find((inc) => inc.status !== 'resolved' && inc.status !== 'relief_dispatched') || d.incidents?.[0];
  const lastTracking = Array.isArray(d.tracking) && d.tracking.length > 0 ? d.tracking[d.tracking.length - 1] : null;

  return {
    incident: activeIncident,
    locationAddress: activeIncident?.location_address || d.request?.pickup_address || 'Mindanao Highway Route',
    lat: activeIncident?.latitude ? Number(activeIncident.latitude) : (lastTracking?.latitude ? Number(lastTracking.latitude) : (d.request?.pickup_lat ? Number(d.request.pickup_lat) : 8.4862)),
    lng: activeIncident?.longitude ? Number(activeIncident.longitude) : (lastTracking?.longitude ? Number(lastTracking.longitude) : (d.request?.pickup_lng ? Number(d.request.pickup_lng) : 124.6522)),
    description: activeIncident?.description || 'Vehicle breakdown / disabled en route. Immediate relief or repair required.',
    incidentType: activeIncident?.incident_type ? activeIncident.incident_type.replace(/_/g, ' ').toUpperCase() : 'VEHICLE BREAKDOWN',
    recommendationTitle: activeIncident?.recommendation_title || 'Vehicle Disabled: Relief Vehicle & Transshipment Needed',
    recommendationNotes: activeIncident?.recommendation_notes || 'Assign an idle relief truck to the incident GPS coordinates to transfer cargo and complete delivery on time.',
  };
}

export function isDeliveryAssignedForMonitoring(d) {
  if (!d || typeof d !== 'object') return false;
  if (d.status === 'completed') return true;
  // Exclude unassigned/pending deliveries awaiting dispatch (they belong in Dispatch Management)
  if (!d.driver_id && !d.driver) return false;
  // Include dispatched deliveries waiting for Fuel Inventory confirmation
  if (d.fuel_issuance_status === 'pending' && d.status === 'pending') return true;
  if (d.status === 'pending' || d.status === 'draft') return false;
  return true;
}

function statusLabel(d) {
  if (!d) return '—';
  if (typeof d === 'string') {
    const step = STATUS_STEPS.find((s) => s.key === d);
    return step ? step.label : d === 'rejected' ? 'Rejected' : d === 'draft' ? 'Draft' : d;
  }

  if (isDeliveryBrokenDown(d)) {
    return 'Broken Down (On Route)';
  }

  if (d.is_relief) {
    if (d.status === 'assigned') return 'Relief Dispatched';
    if (d.status === 'accepted' || d.status === 'arrived_pickup' || d.status === 'loading_cargo') return 'On Route (Relief)';
    if (['out_for_delivery', 'arrived_dropoff', 'unloading_cargo'].includes(d.status)) return 'On Route (Relief)';
    if (d.status === 'completed') return 'Completed (Relief)';
  }

  let baseLabel = 'Pending';
  if (!d.driver_id) {
    if (d.request?.reschedule_status === 'proposed') {
      const pDate = d.request?.reschedule_proposed_date ? new Date(d.request.reschedule_proposed_date).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }) : 'Date';
      baseLabel = `Reschedule Proposed (${pDate})`;
    } else {
      baseLabel = 'Awaiting Driver';
    }
  } else {
    if (d.fuel_issuance_status === 'pending' && d.status === 'pending') {
      baseLabel = 'Pending Fuel Issuance';
    } else if (d.status === 'returning_to_hq' && d.hq_arrived_at) {
      baseLabel = 'Awaiting Post-Trip Inspection';
    } else {
      const step = STATUS_STEPS.find((s) => s.key === d.status);
      baseLabel = step ? step.label : d.status === 'rejected' ? 'Rejected' : d.status === 'draft' ? 'Draft' : (d.status || 'Pending');
    }
  }

  if (baseLabel === 'In Transit' || baseLabel === 'On Delivery') {
    baseLabel = 'On Route';
  }

  if (isDeliveryDelayed(d)) {
    return `${baseLabel} – Delayed`;
  }
  return baseLabel;
}

function statusBadgeClass(d) {
  if (!d) return 'in-transit';
  if (typeof d === 'string') {
    if (d === 'returning_to_hq') return 'returning';
    if (d === 'completed') return 'completed';
    if (d === 'assigned') return 'dispatched';
    if (d === 'pending' || d === 'draft') return 'pending';
    if (d === 'rejected') return 'rejected';
    return 'in-transit';
  }
  if (isDeliveryBrokenDown(d)) {
    return 'broken-down';
  }
  if (d.is_relief) {
    return 'relief-dispatched';
  }
  if (isDeliveryDelayed(d)) {
    return 'delayed';
  }
  if (!d.driver_id) {
    if (d.request?.reschedule_status === 'proposed') return 'reschedule-proposed';
    return 'awaiting-driver';
  }
  const status = d.status;
  if (status === 'returning_to_hq') return 'returning';
  if (status === 'completed') return 'completed';
  if (status === 'assigned') return 'dispatched';
  if (status === 'pending' || status === 'draft') return 'pending';
  if (status === 'rejected') return 'rejected';
  return 'in-transit';
}

function formatDeliveryDate(dateString) {
  if (!dateString) return '—';
  const isoStr = typeof dateString === 'string' ? dateString.replace(' ', 'T') : dateString;
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return String(dateString);
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatTime(dateString) {
  return dateString ? new Date(dateString).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
}

function formatRelativeTime(dateString) {
  if (!dateString) return 'Just now';
  const d = new Date(dateString);
  if (isNaN(d.getTime())) return 'Just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

function deliveryCode(id) {
  return `DLV${String(id).padStart(4, '0')}`;
}

function DeliveryPage() {
  const location = useLocation();
  const [deliveries, setDeliveries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [currentDate, setCurrentDate] = useState('');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('recent');
  const [viewTab, setViewTab] = useState('active'); // 'active' | 'completed'
  const [activeFilter, setActiveFilter] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 8;
  const [selectedDelivery, setSelectedDelivery] = useState(null);
  const [showMapModal, setShowMapModal] = useState(false);
  const [eta, setEta] = useState(null);
  const [detectedHazards, setDetectedHazards] = useState([]);

  // Deep-link from Action Required, calendar, notification, or Driver modal (?delivery_id=...&open_map=true)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const delId = params.get('delivery_id') || params.get('id');
    const autoOpenMap = params.get('open_map') === 'true' || params.get('map') === 'true';
    if (delId && deliveries.length > 0) {
      const matched = deliveries.find((d) => Number(d.delivery_id) === Number(delId));
      if (matched) {
        setSelectedDelivery(matched);
        if (matched.status === 'completed') {
          setViewTab('completed');
        } else {
          setViewTab('active');
        }
        setActiveFilter('all');
        if (autoOpenMap) {
          const s = (matched.status || '').toLowerCase();
          const isMoving = ['in_transit', 'in transit', 'out_for_delivery', 'departed', 'started', 'arrived_pickup', 'loading_cargo', 'arrived_dropoff', 'unloading_cargo'].includes(s);
          if (isMoving) {
            setEta(null);
            setDetectedHazards([]);
            setShowMapModal(true);
          }
        }
        setTimeout(() => {
          const panel = document.querySelector('.delivery-panel.active') || document.querySelector('.delivery-panel');
          if (panel) {
            panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        }, 150);
      }
    }
  }, [location.search, deliveries]);
  const [forecast, setForecast] = useState(null);
  const [rescheduleTarget, setRescheduleTarget] = useState(null);
  const [rescheduleDriverId, setRescheduleDriverId] = useState('');
  const [rescheduleVehicleId, setRescheduleVehicleId] = useState('');
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleSlot, setRescheduleSlot] = useState('09:00 AM');
  const [rescheduleRemarks, setRescheduleRemarks] = useState('');
  const [rescheduleSubmitting, setRescheduleSubmitting] = useState(false);
  const [rescheduleErrorMsg, setRescheduleErrorMsg] = useState('');
  const [rescheduleSuccessMsg, setRescheduleSuccessMsg] = useState('');

  const [delayActionModalOpen, setDelayActionModalOpen] = useState(false);
  const [delayActionMode, setDelayActionMode] = useState('notify_customer'); // 'notify_customer' | 'ping_driver'
  const [delayActionTarget, setDelayActionTarget] = useState(null);

  const openNotifyCustomerModal = (d) => {
    setDelayActionTarget(d);
    setDelayActionMode('notify_customer');
    setDelayActionModalOpen(true);
  };

  const openPingDriverModal = (d) => {
    setDelayActionTarget(d);
    setDelayActionMode('ping_driver');
    setDelayActionModalOpen(true);
  };

  const handleDelayActionSuccess = (updatedDelivery) => {
    if (updatedDelivery) {
      setDeliveries((prev) =>
        prev.map((d) => (d.delivery_id === updatedDelivery.delivery_id ? updatedDelivery : d))
      );
      if (selectedDelivery && selectedDelivery.delivery_id === updatedDelivery.delivery_id) {
        setSelectedDelivery(updatedDelivery);
      }
    }
    loadData();
  };

  const [receiptModalOpen, setReceiptModalOpen] = useState(false);
  const [receiptModalDelivery, setReceiptModalDelivery] = useState(null);
  const [receiptModalReadOnly, setReceiptModalReadOnly] = useState(false);
  const [inspectionModalOpen, setInspectionModalOpen] = useState(false);

  const openReceiptModal = (d, isReadOnly = false) => {
    setReceiptModalDelivery(d);
    setReceiptModalReadOnly(isReadOnly);
    setReceiptModalOpen(true);
  };

  const handleReceiptSuccess = (updatedDelivery) => {
    if (updatedDelivery) {
      setDeliveries((prev) =>
        prev.map((d) => (d.delivery_id === updatedDelivery.delivery_id ? { ...d, ...updatedDelivery } : d))
      );
      if (selectedDelivery && selectedDelivery.delivery_id === updatedDelivery.delivery_id) {
        setSelectedDelivery((prev) => ({ ...prev, ...updatedDelivery }));
      }
    }
    loadData();
  };

  const [drivers, setDrivers] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [reassignTarget, setReassignTarget] = useState(null);
  const [reassignDriverId, setReassignDriverId] = useState('');
  const [reassignVehicleId, setReassignVehicleId] = useState('');
  const [reassignRemarks, setReassignRemarks] = useState('');
  const [reassignSubmitting, setReassignSubmitting] = useState(false);
  const [reassignError, setReassignError] = useState('');
  const [reassignSuccessMsg, setReassignSuccessMsg] = useState('');

  const availableDrivers = useMemo(
    () => drivers.filter((d) => d.status === 'active' && d.availability_status === 'available'),
    [drivers]
  );
  const availableVehicles = useMemo(
    () => vehicles.filter((v) => v.status === 'available'),
    [vehicles]
  );
  const hasAvailableDrivers = availableDrivers.length > 0;
  const hasAvailableVehicles = availableVehicles.length > 0;
  const canReassign = hasAvailableDrivers && hasAvailableVehicles;

  const openReassignModal = (d) => {
    setReassignTarget(d);
    setReassignDriverId(availableDrivers[0]?.driver_id || '');
    setReassignVehicleId(availableVehicles[0]?.vehicle_id || '');
    setReassignRemarks('Re-assigned due to dispatch delay');
    setReassignError('');
    setReassignSuccessMsg('');
  };

  const handleConfirmReassign = async () => {
    if (!reassignTarget || !reassignDriverId || !reassignVehicleId) {
      setReassignError('Please select both an available driver and vehicle.');
      return;
    }
    setReassignSubmitting(true);
    setReassignError('');
    try {
      await api.post(`/deliveries/${reassignTarget.delivery_id}/dispatch`, {
        driver_id: reassignDriverId,
        vehicle_id: reassignVehicleId,
        remarks: reassignRemarks.trim() || undefined,
      });
      setReassignSuccessMsg('Driver and vehicle successfully re-assigned!');
      setTimeout(async () => {
        setReassignTarget(null);
        setReassignSuccessMsg('');
        await loadData();
      }, 1400);
    } catch (err) {
      setReassignError(err.response?.data?.message || 'Failed to re-assign driver.');
    } finally {
      setReassignSubmitting(false);
    }
  };

  const openRescheduleModal = (d) => {
    setRescheduleTarget(d);
    setRescheduleDriverId(availableDrivers[0]?.driver_id || '');
    setRescheduleVehicleId(availableVehicles[0]?.vehicle_id || '');
    setRescheduleDate(d.request?.reschedule_proposed_date || forecast?.earliest_available_date || '');
    setRescheduleSlot(d.request?.reschedule_proposed_time_slot || forecast?.earliest_available_slot || '09:00 AM');
    setRescheduleRemarks('Re-assigned & rescheduled due to dispatch delay');
    setRescheduleErrorMsg('');
    setRescheduleSuccessMsg('');
  };

  const handleSendRescheduleProposal = async () => {
    if (!rescheduleTarget) return;
    setRescheduleSubmitting(true);
    setRescheduleErrorMsg('');
    try {
      if (rescheduleDriverId && rescheduleVehicleId) {
        await api.post(`/deliveries/${rescheduleTarget.delivery_id}/dispatch`, {
          driver_id: rescheduleDriverId,
          vehicle_id: rescheduleVehicleId,
          trip_date: rescheduleDate || undefined,
          remarks: rescheduleRemarks.trim() || undefined,
        });
      }

      if (rescheduleDate) {
        await api.post(`/deliveries/${rescheduleTarget.delivery_id}/propose-reschedule`, {
          proposed_date: rescheduleDate,
          proposed_time_slot: rescheduleSlot || '09:00 AM',
        });
      }

      setRescheduleSuccessMsg('Delivery re-scheduled and assigned successfully!');
      setTimeout(async () => {
        setRescheduleTarget(null);
        setRescheduleSuccessMsg('');
        await loadData();
      }, 1400);
    } catch (err) {
      setRescheduleErrorMsg(err.response?.data?.message || 'Failed to re-schedule delivery.');
    } finally {
      setRescheduleSubmitting(false);
    }
  };

  useEffect(() => {
    const update = () => setCurrentDate(new Date().toLocaleDateString('en-PH', { weekday: 'short', year: 'numeric', month: 'long', day: 'numeric' }));
    update();
    const interval = setInterval(update, 60000);
    return () => clearInterval(interval);
  }, []);

  const loadData = useCallback(async (isSilent = false) => {
    if (!isSilent) {
      setLoading(true);
      setLoadError('');
    }
    try {
      const [res, forecastRes, driversRes, vehiclesRes] = await Promise.all([
        api.get('/deliveries', { skipCache: true }),
        isSilent ? Promise.resolve(null) : api.get('/fleet/availability-forecast').catch(() => ({ data: null })),
        api.get('/drivers', { skipCache: true }).catch(() => ({ data: [] })),
        api.get('/vehicles', { skipCache: true }).catch(() => ({ data: [] })),
      ]);
      setDeliveries(res.data || []);
      if (forecastRes?.data) setForecast(forecastRes.data);
      if (driversRes?.data) setDrivers(driversRes.data || []);
      if (vehiclesRes?.data) setVehicles(vehiclesRes.data || []);
    } catch {
      if (!isSilent) {
        setLoadError('Could not load deliveries. Is the backend running and are you logged in?');
      }
    } finally {
      if (!isSilent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadData(false);

    // Instant real-time updates via Laravel Reverb WebSocket
    const unsubscribe = reverb.subscribe('deliveries', 'delivery.updated', () => {
      loadData(true);
    });

    // Instant real-time location updates via Laravel Reverb WebSocket
    const unsubscribeLocation = reverb.subscribe('deliveries', 'delivery.location_updated', (data) => {
      const loc = data?.location || data;
      if (!loc || !loc.delivery_id) return;

      setDeliveries((prev) =>
        prev.map((d) => {
          if (d.delivery_id === loc.delivery_id) {
            const tracking = Array.isArray(d.tracking) ? [...d.tracking] : [];
            tracking.push({
              tracking_id: loc.tracking_id || Date.now(),
              latitude: loc.latitude,
              longitude: loc.longitude,
              speed: loc.speed !== undefined ? loc.speed : null,
              status_update: loc.status,
              timestamp: loc.timestamp || new Date().toISOString(),
            });
            return {
              ...d,
              tracking,
            };
          }
          return d;
        })
      );
    });

    // Controlled background poll (7s, bypasses read cache, pauses when tab hidden, never overlaps)
    let isPolling = false;
    const pollDeliveries = async () => {
      if (isPolling || (typeof document !== 'undefined' && document.hidden)) return;
      isPolling = true;
      try {
        const res = await api.get('/deliveries', { skipCache: true });
        const freshList = Array.isArray(res.data) ? res.data : [];
        setDeliveries(freshList);
        setSelectedDelivery((prevSelected) => {
          if (!prevSelected?.delivery_id) return prevSelected;
          const updated = freshList.find((d) => d.delivery_id === prevSelected.delivery_id);
          return updated || prevSelected;
        });
      } catch (err) {
        console.error('Delivery monitoring refresh failed:', err);
      } finally {
        isPolling = false;
      }
    };

    const handleFocus = () => {
      if (!document.hidden) pollDeliveries();
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);

    const interval = setInterval(pollDeliveries, 7000);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
      unsubscribe();
      unsubscribeLocation();
    };
  }, [loadData]);

  // Live 2.5-second tracking stream while ViewLocationMap modal is open (scoped, skips read cache, no overlap)
  useEffect(() => {
    if (!showMapModal || !selectedDelivery?.delivery_id) return;
    const delId = selectedDelivery.delivery_id;
    let isStreaming = false;

    const streamInterval = setInterval(async () => {
      if (isStreaming || (typeof document !== 'undefined' && document.hidden)) return;
      isStreaming = true;
      try {
        const res = await api.get(`/deliveries/${delId}`, { skipCache: true });
        if (res?.data) {
          const fresh = res.data;
          setSelectedDelivery(fresh);
          setDeliveries((prev) =>
            prev.map((d) => (d.delivery_id === fresh.delivery_id ? fresh : d))
          );
        }
      } catch (err) {
        // Silent safety ignore
      } finally {
        isStreaming = false;
      }
    }, 2500);

    return () => clearInterval(streamInterval);
  }, [showMapModal, selectedDelivery?.delivery_id]);

  useEffect(() => {
    if (!selectedDelivery) return;
    const fresh = deliveries.find((d) => d.delivery_id === selectedDelivery.delivery_id);
    if (fresh) setSelectedDelivery(fresh);
  }, [deliveries, selectedDelivery]);

  const stats = useMemo(() => {
    const monitored = deliveries.filter(isDeliveryAssignedForMonitoring);
    const all = monitored.filter((d) => !['completed', 'rejected'].includes(d.status)).length;
    const active = monitored.filter((d) => !isDeliveryBrokenDown(d) && ['accepted', 'arrived_pickup', 'loading_cargo', 'out_for_delivery', 'arrived_dropoff', 'unloading_cargo'].includes(d.status)).length;
    const brokenDown = monitored.filter(isDeliveryBrokenDown).length;
    const returning = monitored.filter((d) => d.status === 'returning_to_hq').length;
    const delayed = monitored.filter((d) => !isDeliveryBrokenDown(d) && isDeliveryDelayed(d)).length;
    const completed = monitored.filter((d) => d.status === 'completed').length;
    return { all, active, returning, brokenDown, delayed, completed };
  }, [deliveries]);

  useEffect(() => {
    setCurrentPage(1);
  }, [viewTab, activeFilter, search, sortBy]);

  const filteredDeliveries = useMemo(() => {
    let list = deliveries.filter(isDeliveryAssignedForMonitoring);

    // Primary viewTab filtering:
    if (viewTab === 'completed') {
      list = list.filter((d) => d.status === 'completed');
    } else {
      list = list.filter((d) => d.status !== 'completed');

      // Optional granular sub-filter from clicking KPI cards:
      if (activeFilter === 'active' || activeFilter === 'inTransit') {
        list = list.filter((d) => !isDeliveryBrokenDown(d) && ['accepted', 'arrived_pickup', 'loading_cargo', 'out_for_delivery', 'arrived_dropoff', 'unloading_cargo'].includes(d.status));
      } else if (activeFilter === 'returning') {
        list = list.filter((d) => d.status === 'returning_to_hq');
      } else if (activeFilter === 'brokenDown') {
        list = list.filter(isDeliveryBrokenDown);
      } else if (activeFilter === 'delayed') {
        list = list.filter(isDeliveryDelayed);
      }
    }

    if (search.trim()) {
      const term = search.toLowerCase();
      list = list.filter((d) => {
        const idStr = deliveryCode(d.delivery_id).toLowerCase();
        const haystack = `${idStr} ${d.request?.customer?.full_name || ''} ${d.driver?.user?.full_name || ''} ${d.vehicle?.model || ''} ${d.vehicle?.plate_number || ''}`.toLowerCase();
        return haystack.includes(term);
      });
    }

    const getTimestamp = (d) => {
      const timeStr =
        viewTab === 'completed'
          ? (d.end_time || d.updated_at || d.delivered_at || d.created_at)
          : (d.updated_at || d.start_time || d.created_at);
      if (!timeStr) return 0;
      const t = new Date(typeof timeStr === 'string' ? timeStr.replace(' ', 'T') : timeStr).getTime();
      return isNaN(t) ? 0 : t;
    };

    if (sortBy === 'recent') {
      list.sort((a, b) => {
        const diff = getTimestamp(b) - getTimestamp(a);
        return diff !== 0 ? diff : (Number(b.delivery_id) || 0) - (Number(a.delivery_id) || 0);
      });
    } else if (sortBy === 'oldest') {
      list.sort((a, b) => {
        const diff = getTimestamp(a) - getTimestamp(b);
        return diff !== 0 ? diff : (Number(a.delivery_id) || 0) - (Number(b.delivery_id) || 0);
      });
    } else if (sortBy === 'id_asc') {
      list.sort((a, b) => (Number(a.delivery_id) || 0) - (Number(b.delivery_id) || 0));
    } else if (sortBy === 'id_desc') {
      list.sort((a, b) => (Number(b.delivery_id) || 0) - (Number(a.delivery_id) || 0));
    } else if (sortBy === 'name_asc') {
      list.sort((a, b) => {
        const nameA = a.request?.customer?.full_name || '';
        const nameB = b.request?.customer?.full_name || '';
        return nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
      });
    } else if (sortBy === 'name_desc') {
      list.sort((a, b) => {
        const nameA = a.request?.customer?.full_name || '';
        const nameB = b.request?.customer?.full_name || '';
        return nameB.localeCompare(nameA, undefined, { sensitivity: 'base' });
      });
    }

    return list;
  }, [deliveries, viewTab, activeFilter, search, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredDeliveries.length / PAGE_SIZE));
  const paginatedDeliveries = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredDeliveries.slice(start, start + PAGE_SIZE);
  }, [filteredDeliveries, currentPage, PAGE_SIZE]);

  const openDeliveryPanel = (delivery) => setSelectedDelivery(delivery);
  const closeDeliveryPanel = () => setSelectedDelivery(null);
  const openMapModal = () => { setEta(null); setDetectedHazards([]); setShowMapModal(true); };
  const closeMapModal = () => { setShowMapModal(false); setDetectedHazards([]); };

  const [noShowActionLoading, setNoShowActionLoading] = useState(false);

  const getActiveNoShowIncident = (d) => {
    if (!d || !Array.isArray(d.incidents)) return null;
    return d.incidents.find(
      (inc) =>
        inc.status !== 'resolved' &&
        (inc.incident_type === 'customer_no_show' ||
          (Array.isArray(inc.incident_types) && inc.incident_types.includes('customer_no_show')))
    ) || null;
  };

  const handleNoShowReturnToHq = async (delivery) => {
    if (!delivery) return;
    const isLoaded = ['loading_cargo', 'out_for_delivery', 'arrived_dropoff', 'unloading_cargo'].includes(delivery.status);
    const confirmMsg = isLoaded
      ? `Switch ${deliveryCode(delivery.delivery_id)} to "Returning to HQ" so the driver brings the cargo safely back to the HJY warehouse and emails the customer?`
      : `Switch ${deliveryCode(delivery.delivery_id)} to "Returning to HQ" due to Customer No-Show at pickup and notify the customer via Gmail?`;
    if (!window.confirm(confirmMsg)) return;

    setNoShowActionLoading(true);
    try {
      const res = await api.post(`/deliveries/${delivery.delivery_id}/no-show-return-hq`, {});
      if (res.data?.delivery) {
        setSelectedDelivery(res.data.delivery);
      }
      await loadData(true);
      window.alert(res.data?.message || 'Truck instructed to Return to HQ and customer has been notified.');
    } catch (err) {
      window.alert(err.response?.data?.message || 'Could not update delivery to Return to HQ.');
    } finally {
      setNoShowActionLoading(false);
    }
  };

  const currentStepIndex = selectedDelivery
    ? selectedDelivery.status === 'returning_to_hq' && selectedDelivery.hq_arrived_at
      ? STATUS_STEPS.findIndex((s) => s.key === 'arrived_hq')
      : STATUS_STEPS.findIndex((s) => s.key === selectedDelivery.status)
    : -1;

  const sortedTracking = useMemo(() => {
    const tracking = selectedDelivery?.tracking || [];
    const valid = tracking.filter(
      (entry) =>
        entry.latitude != null &&
        entry.longitude != null &&
        !isNaN(Number(entry.latitude)) &&
        !isNaN(Number(entry.longitude))
    );
    return [...valid].sort((a, b) => {
      const timeA = a.timestamp ? new Date(a.timestamp).getTime() : 0;
      const timeB = b.timestamp ? new Date(b.timestamp).getTime() : 0;
      if (timeA && timeB && timeA !== timeB) {
        return timeA - timeB;
      }
      return (Number(a.tracking_id) || 0) - (Number(b.tracking_id) || 0);
    });
  }, [selectedDelivery]);

  const latestDriverLocation = useMemo(() => {
    if (!sortedTracking.length) return null;
    const latest = sortedTracking[sortedTracking.length - 1];
    return {
      lat: Number(latest.latitude),
      lng: Number(latest.longitude),
      timestamp: latest.timestamp,
      status: latest.status_update || selectedDelivery?.status,
      tracking_id: latest.tracking_id,
    };
  }, [sortedTracking, selectedDelivery]);

  const selectedDeliverySpeedMetrics = useMemo(() => {
    return computeTripSpeedMetrics(sortedTracking, latestDriverLocation);
  }, [sortedTracking, latestDriverLocation]);

  const deliverySpeeds = useMemo(() => {
    const map = new Map();
    deliveries.forEach((d) => {
      if (Array.isArray(d.tracking) && d.tracking.length > 0) {
        map.set(d.delivery_id, computeTripSpeedMetrics(d.tracking));
      }
    });
    return map;
  }, [deliveries]);

  const timeForStep = (stepKey) => {
    if (!selectedDelivery) return '';
    const entry = (selectedDelivery.tracking || []).find((t) => t.status_update === stepKey);
    if (entry) return formatTime(entry.timestamp);
    if (stepKey === 'arrived_hq' && selectedDelivery.hq_arrived_at) {
      return formatTime(selectedDelivery.hq_arrived_at);
    }
    return '';
  };

  return (
    <>
      <div className="dashboard-container">
        <Sidebar activePage="delivery" />

        <div className="main-content">
          <header className="header">
            <div className="page-info"><span className="breadcrumb">Page/Delivery Monitoring</span><h1 className="page-title">DELIVERY MONITORING</h1></div>
            <div className="header-actions">
              <div className="date-picker"><span>{currentDate}</span><i className="far fa-calendar-alt"></i></div>
              <NotificationBell />
            </div>
          </header>

          {loadError && <div className="form-error" style={{ margin: '16px 0', color: '#d32f2f' }}>{loadError}</div>}

          <div className="monitoring-stats">
            <div
              className={`stat-card ${viewTab === 'active' && activeFilter === 'all' ? 'active-filter' : ''}`}
              onClick={() => { setViewTab('active'); setActiveFilter('all'); }}
              title="View All Monitored Deliveries"
            >
              <div className="stat-badge green">{stats.all}</div>
              <span className="stat-label">All Deliveries</span>
            </div>

            <div
              className={`stat-card ${viewTab === 'active' && (activeFilter === 'active' || activeFilter === 'inTransit') ? 'active-filter' : ''}`}
              onClick={() => { setViewTab('active'); setActiveFilter('active'); }}
              title="Filter by Active Deliveries (On Route)"
            >
              <div className="stat-badge blue">{stats.active}</div>
              <span className="stat-label">Active Deliveries</span>
            </div>

            <div
              className={`stat-card ${viewTab === 'active' && activeFilter === 'returning' ? 'active-filter' : ''}`}
              onClick={() => { setViewTab('active'); setActiveFilter('returning'); }}
              title="Filter by Returning to HQ"
            >
              <div className="stat-badge orange">{stats.returning}</div>
              <span className="stat-label">Returning to HQ</span>
            </div>

            <div
              className={`stat-card ${viewTab === 'active' && activeFilter === 'brokenDown' ? 'active-filter' : ''}`}
              onClick={() => { setViewTab('active'); setActiveFilter('brokenDown'); }}
              title="Filter by Broken Down Deliveries"
              style={stats.brokenDown > 0 ? { borderColor: '#FCA5A5', background: '#FEF2F2' } : {}}
            >
              <div
                className="stat-badge red"
                style={{
                  background: stats.brokenDown > 0 ? '#DC2626' : '#94A3B8',
                  color: '#fff',
                  boxShadow: stats.brokenDown > 0 ? '0 0 8px rgba(220, 38, 38, 0.4)' : 'none',
                }}
              >
                {stats.brokenDown}
              </div>
              <span
                className="stat-label"
                style={stats.brokenDown > 0 ? { color: '#991B1B', fontWeight: 700 } : {}}
              >
                Broken Down
              </span>
            </div>

            <div
              className={`stat-card ${viewTab === 'active' && activeFilter === 'delayed' ? 'active-filter' : ''}`}
              onClick={() => { setViewTab('active'); setActiveFilter('delayed'); }}
              title="Filter by Delayed Deliveries"
            >
              <div className="stat-badge red">{stats.delayed}</div>
              <span className="stat-label">Delayed</span>
            </div>

            <div
              className={`stat-card ${viewTab === 'completed' ? 'active-filter' : ''}`}
              onClick={() => { setViewTab('completed'); setActiveFilter('all'); }}
              title="View Completed Deliveries (History)"
            >
              <div className="stat-badge green-dark">{stats.completed}</div>
              <span className="stat-label">Completed</span>
            </div>
          </div>

          <div className="content-section">
            <div className="section-header">
              <h3 className="section-title">
                {viewTab === 'completed' ? 'Completed Deliveries' : 'All Deliveries'}
              </h3>
              <div className="section-controls">
                <div className="search-bar">
                  <i className="fas fa-search"></i>
                  <input
                    type="text"
                    placeholder="Search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>

                <button
                  className={`btn-tab-toggle ${viewTab === 'completed' ? 'viewing-completed' : ''}`}
                  onClick={() => {
                    setViewTab(viewTab === 'completed' ? 'active' : 'completed');
                    setActiveFilter('all');
                  }}
                  title={viewTab === 'completed' ? 'Switch to Active Deliveries' : 'Switch to Completed Deliveries'}
                >
                  <i className={`fas ${viewTab === 'completed' ? 'fa-truck' : 'fa-check-circle'}`}></i>
                  {viewTab === 'completed' ? 'Active Deliveries' : 'Completed Deliveries'}
                </button>

                <div className="sort-dropdown">
                  <span>Sort by</span>
                  <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
                    <option value="recent">Most Recent</option>
                    <option value="oldest">Oldest</option>
                    <option value="id_asc">ID (DLV001 →)</option>
                    <option value="id_desc">ID (DLV999 →)</option>
                    <option value="name_asc">Customer (A – Z)</option>
                    <option value="name_desc">Customer (Z – A)</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="section-content">
              <table className="data-table monitoring-table">
                <thead>
                  {viewTab === 'completed' ? (
                    <tr>
                      <th>Delivery ID</th>
                      <th>Customer</th>
                      <th>Driver</th>
                      <th>Vehicle</th>
                      <th>Trip Duration &amp; Distance</th>
                      <th>Fuel Consumed</th>
                      <th style={{ textAlign: 'center' }}>Status</th>
                    </tr>
                  ) : (
                    <tr>
                      <th>Delivery ID</th>
                      <th>Customer</th>
                      <th>Driver</th>
                      <th>Vehicle</th>
                      <th>Last Update</th>
                      <th style={{ textAlign: 'center' }}>Status</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {loading ? (
                    <TableSkeleton rows={5} columns={viewTab === 'completed' ? 7 : 6} />
                  ) : paginatedDeliveries.length === 0 ? (
                    <tr>
                      <td colSpan={viewTab === 'completed' ? '7' : '6'} style={{ textAlign: 'center', padding: 24, color: '#64748b' }}>
                        {viewTab === 'completed' ? 'No completed deliveries found.' : 'No active deliveries found.'}
                      </td>
                    </tr>
                  ) : (
                    paginatedDeliveries.map((d) => {
                      if (viewTab === 'completed') {
                        const tripDuration = formatTripDuration(d.start_time || d.created_at, d.end_time || d.updated_at);
                        const fuelInfo = getFuelMetrics(d);
                        const distLabel = fuelInfo.distance !== '—' ? `${fuelInfo.distance} km` : (d.request?.distance_km ? `${d.request.distance_km} km` : '—');

                        return (
                          <tr className="delivery-row" key={d.delivery_id} onClick={() => openDeliveryPanel(d)}>
                            <td className="delivery-id">{deliveryCode(d.delivery_id)}</td>
                            <td>{d.request?.customer?.full_name || '—'}</td>
                            <td>{d.driver?.user?.full_name || 'Unassigned'}</td>
                            <td>{d.vehicle ? `${d.vehicle.model} – ${d.vehicle.plate_number}` : 'Unassigned'}</td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                <span style={{ fontWeight: 600, color: '#334155', fontSize: '13px' }}>
                                  <i className="far fa-clock" style={{ marginRight: '4px', color: '#6366f1' }}></i>
                                  {tripDuration}
                                </span>
                                <span style={{ fontSize: '11px', color: '#64748b' }}>
                                  🛣️ {distLabel}
                                </span>
                              </div>
                            </td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                <span style={{ fontWeight: 600, color: '#ea580c', fontSize: '13px' }}>
                                  ⛽ {fuelInfo.consumed} {fuelInfo.unit}
                                </span>
                                <span style={{ fontSize: '11px', color: '#16a34a' }}>
                                  {fuelInfo.efficiency !== '—' ? `${fuelInfo.efficiency}` : 'Standard'}
                                </span>
                              </div>
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                                <span className="status-badge-monitor completed" onClick={(e) => { e.stopPropagation(); openDeliveryPanel(d); }}>
                                  <i className="fas fa-check" style={{ marginRight: '4px', fontSize: '10px' }}></i>
                                  Completed
                                </span>
                              </div>
                            </td>
                          </tr>
                        );
                      }

                      const delayed = isDeliveryDelayed(d);
                      const delayInfo = delayed ? getDelayDetails(d) : null;
                      return (
                        <tr className={`delivery-row ${delayed ? 'delayed-row' : ''}`} key={d.delivery_id} onClick={() => openDeliveryPanel(d)}>
                          <td className="delivery-id">{deliveryCode(d.delivery_id)}</td>
                          <td>{d.request?.customer?.full_name || '—'}</td>
                          <td>{d.driver?.user?.full_name || 'Unassigned'}</td>
                          <td>{d.vehicle ? `${d.vehicle.model} – ${d.vehicle.plate_number}` : 'Unassigned'}</td>
                          <td>{formatDeliveryDate(d.updated_at)}</td>
                          <td style={{ textAlign: 'center' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px', flexWrap: 'wrap' }}>
                              <span
                                className={`status-badge-monitor ${statusBadgeClass(d)}`}
                                onClick={(e) => { e.stopPropagation(); openDeliveryPanel(d); }}
                                title={delayed && delayInfo ? `Delayed: ${delayInfo.fullLabel}` : undefined}
                              >
                                {delayed && <i className="fas fa-exclamation-triangle" style={{ marginRight: '5px', fontSize: '11px' }}></i>}
                                {statusLabel(d)}
                              </span>
                              {delayed && delayInfo && (
                                <span
                                  className="delayed-duration-chip"
                                  title={delayInfo.fullLabel}
                                  onClick={(e) => { e.stopPropagation(); openDeliveryPanel(d); }}
                                >
                                  <i className="far fa-clock" style={{ marginRight: '4px', fontSize: '10px' }}></i>
                                  {delayInfo.durationText}
                                </span>
                              )}
                              {(() => {
                                const speedInfo = deliverySpeeds.get(d.delivery_id);
                                if (!speedInfo || !speedInfo.totalPointsCount) return null;
                                return (
                                  <span
                                    className={`table-speed-chip ${speedInfo.category.badgeClass}`}
                                    title={`Speed: ${speedInfo.currentSpeed} km/h • ${speedInfo.category.label} (Avg: ${speedInfo.avgSpeed} km/h, Peak: ${speedInfo.peakSpeed} km/h)`}
                                    style={{
                                      background: speedInfo.category.bg,
                                      color: speedInfo.category.color,
                                      borderColor: speedInfo.category.border,
                                    }}
                                  >
                                    <i className={`fas ${speedInfo.category.icon}`} style={{ fontSize: '9px', marginRight: '3px' }}></i>
                                    {speedInfo.currentSpeed} km/h
                                  </span>
                                );
                              })()}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            <div className="delivery-footer">
              <div className="delivery-info">
                <i className="fa-solid fa-circle-exclamation"></i>
                <span>
                  Select a Delivery Row to expand{' '}
                  <strong>{viewTab === 'completed' ? 'Post-Delivery Metrics & Audit' : 'Delivery details'}</strong>.
                </span>
              </div>

              <div className="pagination-controls">
                <span className="pagination-label">Page</span>
                <button
                  className="pagination-btn"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  title="Previous Page"
                >
                  <i className="fas fa-chevron-left"></i>
                </button>
                <span className="pagination-current">{currentPage}</span>
                <button
                  className="pagination-btn"
                  disabled={currentPage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  title="Next Page"
                >
                  <i className="fas fa-chevron-right"></i>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Delivery Details Panel (Active Deliveries Side Drawer) */}
      <div className={`delivery-panel${selectedDelivery && selectedDelivery.status !== 'completed' && viewTab !== 'completed' ? ' active' : ''}`}>
        {selectedDelivery && selectedDelivery.status !== 'completed' && viewTab !== 'completed' && (
          <>
            <div className="delivery-panel-header">
              <span><i className="fas fa-truck"></i> Delivery Details</span>
              <i className="fas fa-arrow-left" onClick={closeDeliveryPanel}></i>
            </div>
            <div className="delivery-panel-content">
              <div className="panel-delivery-id">{deliveryCode(selectedDelivery.delivery_id)}</div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', marginBottom: '2px' }}>
                <div className="panel-customer-name" style={{ margin: 0 }}>{selectedDelivery.request?.customer?.full_name || '—'}</div>
                {selectedDelivery.is_relief && (
                  <span
                    style={{
                      background: 'rgba(245, 158, 11, 0.18)',
                      border: '1.5px solid #F59E0B',
                      color: '#FCD34D',
                      borderRadius: '6px',
                      padding: '3px 8px',
                      fontSize: '11px',
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      whiteSpace: 'nowrap',
                      letterSpacing: '0.3px',
                    }}
                  >
                    <i className="fas fa-truck-moving" style={{ fontSize: '11px', color: '#F59E0B' }}></i>
                    Relief Active
                  </span>
                )}
              </div>
              <div className="panel-distance">Distance: {selectedDelivery.request?.distance_km ? `${selectedDelivery.request.distance_km} Kilometers` : '—'}</div>
              <div className="panel-status-row">
                <span className="panel-status-label">Status:</span>
                <span className={`panel-status-badge ${statusBadgeClass(selectedDelivery)}`}>
                  {isDeliveryDelayed(selectedDelivery) && <i className="fas fa-exclamation-triangle" style={{ marginRight: '5px', fontSize: '11px' }}></i>}
                  {statusLabel(selectedDelivery)}
                </span>
              </div>

              {isDeliveryDelayed(selectedDelivery) && (() => {
                const delayInfo = getDelayDetails(selectedDelivery);
                return (
                  <div
                    className="panel-delayed-alert-box"
                    style={{
                      background: '#383838',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                      borderRadius: 10,
                      padding: 14,
                      margin: '14px 0',
                      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.25)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                      <div className="panel-delayed-alert-title" style={{ color: '#FCA5A5', fontWeight: 700, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <i className="fas fa-exclamation-triangle" style={{ color: '#EF4444' }}></i> Delayed Delivery Alert
                      </div>
                      <span style={{ fontSize: 11, fontWeight: 700, background: '#DC2626', color: '#fff', padding: '2px 8px', borderRadius: 10 }}>
                        {delayInfo?.durationText || 'Overdue'}
                      </span>
                    </div>

                    <div style={{ fontSize: 12, color: '#D1D5DB', lineHeight: 1.5, marginBottom: 10 }}>
                      <div>Estimated ETA: <strong style={{ color: '#FFFFFF' }}>{delayInfo?.etaDays || 2} day target</strong> ({delayInfo?.targetEtaDateStr})</div>
                      <div>Ongoing duration: <strong style={{ color: '#F87171' }}>{delayInfo?.elapsedDays || 3} days active</strong></div>
                      {selectedDelivery.delay_reason && (
                        <div style={{ marginTop: 6, color: '#FECACA', fontSize: 11, background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.25)', padding: '5px 8px', borderRadius: 6 }}>
                          <i className="fas fa-tag" style={{ marginRight: 4, color: '#F87171' }}></i><strong>Reason:</strong> {selectedDelivery.delay_reason}
                        </div>
                      )}
                      {selectedDelivery.delay_notified_at && (
                        <div style={{ marginTop: 6, color: '#34D399', fontSize: 11, fontWeight: 600 }}>
                          <i className="fas fa-check-circle" style={{ marginRight: 4 }}></i> Customer notified of delay
                        </div>
                      )}
                    </div>

                    {/* Smart Proposed Actions */}
                    <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.1)', paddingTop: 10, marginTop: 8 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: '#9CA3AF', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 5 }}>
                        <i className="fas fa-lightbulb" style={{ color: '#F59E0B' }}></i> Recommended Actions:
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => openNotifyCustomerModal(selectedDelivery)}
                          style={{
                            background: '#DC2626',
                            color: '#ffffff',
                            border: 'none',
                            borderRadius: 6,
                            padding: '8px 12px',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 6,
                            boxShadow: '0 1px 2px rgba(0,0,0,0.2)',
                          }}
                        >
                          <i className="fas fa-bullhorn"></i> Notify Customer of Delay &amp; Revised ETA
                        </button>

                        <button
                          type="button"
                          onClick={() => openPingDriverModal(selectedDelivery)}
                          style={{
                            background: '#2563EB',
                            color: '#ffffff',
                            border: 'none',
                            borderRadius: 6,
                            padding: '8px 12px',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 6,
                            boxShadow: '0 1px 2px rgba(0,0,0,0.2)',
                          }}
                        >
                          <i className="fas fa-satellite-dish"></i> Ping Driver for Delay Reason
                        </button>

                        {canReassign && (
                          <button
                            type="button"
                            onClick={() => openReassignModal(selectedDelivery)}
                            style={{
                              background: '#4F46E5',
                              color: '#ffffff',
                              border: 'none',
                              borderRadius: 6,
                              padding: '8px 12px',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 6,
                              boxShadow: '0 1px 2px rgba(0,0,0,0.2)',
                            }}
                          >
                            <i className="fas fa-user-edit"></i> Re-assign Driver &amp; Vehicle
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => openRescheduleModal(selectedDelivery)}
                          style={{
                            width: '100%',
                            background: 'rgba(255, 255, 255, 0.08)',
                            color: '#F9FAFB',
                            border: '1px solid rgba(255, 255, 255, 0.2)',
                            borderRadius: 6,
                            padding: '8px 12px',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 6,
                            transition: 'all 0.15s ease',
                          }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255, 255, 255, 0.16)'; }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(255, 255, 255, 0.08)'; }}
                        >
                          <i className="far fa-calendar-alt" style={{ color: '#60A5FA' }}></i> Propose Re-schedule
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {selectedDelivery.status === 'completed' && (() => {
                const completedTime = selectedDelivery.end_time || selectedDelivery.updated_at;
                const formattedCompletedDate = completedTime
                  ? new Date(completedTime).toLocaleDateString('en-PH', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })
                  : 'Completed';
                return (
                  <div className="panel-completed-alert-box">
                    <div className="panel-completed-alert-title">
                      <i className="fas fa-check-circle"></i> Delivery Completed &amp; Verified
                    </div>
                    <div className="panel-completed-alert-desc">
                      Delivered on <strong>{formattedCompletedDate}</strong>
                    </div>
                  </div>
                );
              })()}

              <div className="panel-divider"></div>

              <div className="panel-detail"><span className="panel-detail-label">Contact Number:</span><span className="panel-detail-value">{selectedDelivery.request?.customer?.phone || '—'}</span></div>
              <div className="panel-detail"><span className="panel-detail-label">Driver:</span><span className="panel-detail-value">{selectedDelivery.driver?.user?.full_name ? `${selectedDelivery.driver.user.full_name} (DR${String(selectedDelivery.driver.driver_id).padStart(3, '0')})` : 'Unassigned'}</span></div>
              <div className="panel-detail"><span className="panel-detail-label">Vehicle:</span><span className="panel-detail-value">{selectedDelivery.vehicle ? `${selectedDelivery.vehicle.model} – ${selectedDelivery.vehicle.plate_number}` : 'Unassigned'}</span></div>
              <div className="panel-detail">
                <span className="panel-detail-label">Pickup:</span>
                <span className="panel-detail-value">
                  {selectedDelivery.is_relief && selectedDelivery.cargo_loaded && selectedDelivery.relief_origin_address ? (
                    <>
                      <span style={{ color: '#FCD34D', fontWeight: 700 }}>[Breakdown Site] </span>
                      {selectedDelivery.relief_origin_address}
                    </>
                  ) : selectedDelivery.is_relief && !selectedDelivery.cargo_loaded ? (
                    <>
                      <span style={{ color: '#60A5FA', fontWeight: 700 }}>[Direct Pick-up] </span>
                      {selectedDelivery.request?.pickup_address || '—'}
                    </>
                  ) : (
                    selectedDelivery.request?.pickup_address || '—'
                  )}
                </span>
              </div>
              <div className="panel-detail"><span className="panel-detail-label">Drop-Off:</span><span className="panel-detail-value">{selectedDelivery.request?.dropoff_address || '—'}</span></div>
              <div
                className="panel-detail"
                style={{
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  background: 'rgba(255, 255, 255, 0.05)',
                  padding: '10px 12px',
                  borderRadius: '8px',
                  border: '1px solid rgba(255, 255, 255, 0.12)',
                  margin: '8px 0',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                  <span className="panel-detail-label" style={{ color: '#94a3b8', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    <i className="fas fa-user-tag" style={{ marginRight: '5px', color: '#38bdf8' }}></i> Receiver (Contact):
                  </span>
                  <span style={{ fontWeight: 700, color: '#ffffff', fontSize: '14.5px', letterSpacing: '0.2px' }}>
                    {selectedDelivery.request?.receiver_name || selectedDelivery.request?.customer?.full_name || 'Same as Customer'}
                  </span>
                </div>
                {(selectedDelivery.request?.receiver_phone || selectedDelivery.request?.customer?.phone) && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      background: 'rgba(56, 189, 248, 0.15)',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      color: '#38bdf8',
                      padding: '5px 10px',
                      borderRadius: '6px',
                      fontWeight: 700,
                      fontSize: '12.5px',
                      whiteSpace: 'nowrap',
                      marginTop: '2px',
                    }}
                  >
                    <i className="fas fa-phone-alt" style={{ fontSize: '11px' }}></i>
                    {selectedDelivery.request?.receiver_phone || selectedDelivery.request?.customer?.phone}
                  </span>
                )}
              </div>

              {(selectedDelivery.request?.driver_notes || selectedDelivery.request?.location_photo_url) && (
                <div
                  style={{
                    background: 'rgba(255, 255, 255, 0.05)',
                    border: '1px solid rgba(255, 255, 255, 0.12)',
                    borderLeft: '3px solid #f59e0b',
                    borderRadius: '8px',
                    padding: '10px 12px',
                    margin: '8px 0',
                  }}
                >
                  <div style={{ fontSize: '11px', fontWeight: 800, color: '#fbbf24', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <i className="fas fa-sticky-note"></i>
                    <span>Driver Notes from Customer</span>
                  </div>
                  {selectedDelivery.request?.driver_notes && (
                    <div style={{ fontSize: '12.5px', color: '#f8fafc', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                      {selectedDelivery.request.driver_notes}
                    </div>
                  )}
                  {selectedDelivery.request?.location_photo_url && (
                    <div style={{ marginTop: selectedDelivery.request?.driver_notes ? '8px' : '4px' }}>
                      <a
                        href={selectedDelivery.request.location_photo_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ display: 'inline-block', textDecoration: 'none', width: '100%' }}
                      >
                        <img
                          src={selectedDelivery.request.location_photo_url}
                          alt="Customer location landmark"
                          style={{
                            width: '100%',
                            maxHeight: '140px',
                            objectFit: 'cover',
                            borderRadius: '6px',
                            border: '1px solid rgba(255, 255, 255, 0.16)',
                            display: 'block',
                          }}
                        />
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', marginTop: '5px', fontSize: '11.5px', fontWeight: 700, color: '#38bdf8' }}>
                          <i className="fas fa-external-link-alt"></i> View full location photo
                        </span>
                      </a>
                    </div>
                  )}
                </div>
              )}

              {selectedDelivery.request?.service_type && selectedDelivery.request.service_type !== 'standard' && (
                <div className="panel-detail">
                  <span className="panel-detail-label">Service Type:</span>
                  <span className="panel-detail-value" style={{ fontWeight: 700, color: '#0284c7' }}>
                    {selectedDelivery.request.service_type === 'stuffing' ? 'Container Stuffing (Loading)' : 'Container Pull-Out / Pulling'}
                  </span>
                </div>
              )}
              {selectedDelivery.request?.container_number && (
                <div className="panel-detail">
                  <span className="panel-detail-label">Container Number:</span>
                  <span className="panel-detail-value" style={{ fontWeight: 600, color: '#0369a1' }}>
                    {selectedDelivery.request.container_number}
                  </span>
                </div>
              )}
              {selectedDelivery.request?.seal_number && (
                <div className="panel-detail">
                  <span className="panel-detail-label">Seal Number:</span>
                  <span className="panel-detail-value" style={{ fontWeight: 600, color: '#0369a1' }}>
                    {selectedDelivery.request.seal_number}
                  </span>
                </div>
              )}
              {(selectedDelivery.cancellation_reason || selectedDelivery.status === 'cancelled') && (
                <div className="panel-detail" style={{ background: '#fef2f2', padding: '8px 10px', borderRadius: '8px', margin: '8px 0', border: '1px solid #fecaca' }}>
                  <span className="panel-detail-label" style={{ color: '#b91c1c', fontWeight: 700 }}>
                    <i className="fas fa-ban" style={{ marginRight: '5px' }}></i> Cancellation:
                  </span>
                  <span className="panel-detail-value" style={{ color: '#991b1b', fontWeight: 600 }}>
                    {selectedDelivery.cancellation_reason || selectedDelivery.request?.cancellation_reason || 'Cancelled due to accident/incident.'}
                  </span>
                </div>
              )}

              {selectedDelivery.status === 'completed' ? (
                <PostDeliveryMetricsPanel
                  delivery={selectedDelivery}
                  speedMetrics={selectedDeliverySpeedMetrics}
                  onViewRouteMap={openMapModal}
                  hideBanner={true}
                />
              ) : (
                <>

                  <div className="panel-divider"></div>

                  <div className="panel-timeline-title">TRIP TELEMETRY (ODOMETER &amp; FUEL)</div>
                  {(() => {
                    const preTrip = selectedDelivery.checklists?.find((c) => c.type === 'pre_trip');
                    const startingOdo = selectedDelivery.starting_odometer 
                      ?? preTrip?.starting_odometer 
                      ?? selectedDelivery.vehicle?.odometer_reading;
                    const startingFuel = selectedDelivery.starting_fuel 
                      ?? preTrip?.starting_fuel 
                      ?? selectedDelivery.fuel_issued 
                      ?? selectedDelivery.vehicle?.fuel_level;

                    return (
                      <>
                        <div className="panel-detail">
                          <span className="panel-detail-label">Starting Odometer:</span>
                          <span className="panel-detail-value">
                            {startingOdo !== null && startingOdo !== undefined && startingOdo !== ''
                              ? `${Number(startingOdo).toLocaleString()} km`
                              : '—'}
                          </span>
                        </div>
                        <div className="panel-detail">
                          <span className="panel-detail-label">Ending Odometer:</span>
                          <span className="panel-detail-value">
                            {selectedDelivery.ending_odometer !== null && selectedDelivery.ending_odometer !== undefined
                              ? `${Number(selectedDelivery.ending_odometer).toLocaleString()} km`
                              : (selectedDelivery.status === 'completed' ? '—' : 'In Progress')}
                          </span>
                        </div>
                        <div className="panel-detail">
                          <span className="panel-detail-label">Fuel Issued:</span>
                          <span className="panel-detail-value">
                            {selectedDelivery.fuel_issued !== null && selectedDelivery.fuel_issued !== undefined && selectedDelivery.fuel_issued !== ''
                              ? (Number(selectedDelivery.fuel_issued) === 0
                                ? '0 L (Existing Tank)'
                                : `${Number(selectedDelivery.fuel_issued).toLocaleString()} ${selectedDelivery.fuel_unit || 'Liters'}`)
                              : '—'}
                          </span>
                        </div>
                        <div className="panel-detail">
                          <span className="panel-detail-label">Trip Cost:</span>
                          <span className="panel-detail-value" style={{ fontWeight: 700, color: Number(selectedDelivery.fuel_allowance || 0) > 0 ? '#5EEAD4' : '#CBD5E1' }}>
                            ₱{Number(selectedDelivery.fuel_allowance || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </span>
                        </div>
                        <div className="panel-detail">
                          <span className="panel-detail-label">Starting Fuel:</span>
                          <span className="panel-detail-value">
                            {startingFuel !== null && startingFuel !== undefined && startingFuel !== ''
                              ? `${Number(startingFuel).toLocaleString()} ${selectedDelivery.fuel_unit || 'Liters'}`
                              : '—'}
                          </span>
                        </div>
                        <div className="panel-detail">
                          <span className="panel-detail-label">Ending Fuel:</span>
                          <span className="panel-detail-value">
                            {selectedDelivery.ending_fuel !== null && selectedDelivery.ending_fuel !== undefined
                              ? `${Number(selectedDelivery.ending_fuel).toLocaleString()} ${selectedDelivery.fuel_unit || 'Liters'}`
                              : (selectedDelivery.status === 'completed' ? '—' : 'In Progress')}
                          </span>
                        </div>
                      </>
                    );
                  })()}

                  <div className="panel-divider"></div>

                  <InspectionActivitiesSection
                    checklists={selectedDelivery.checklists}
                    deliveryCode={deliveryCode(selectedDelivery.delivery_id)}
                    compact={true}
                    summaryOnly={true}
                    onOpenModal={() => setInspectionModalOpen(true)}
                  />

                  <div className="panel-divider"></div>

                  <div className="panel-timeline-title">LIVE MOVEMENT &amp; SPEED TELEMETRY</div>
                  <div className="panel-detail">
                    <span className="panel-detail-label">Current Speed:</span>
                    <span className="panel-detail-value" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                      <span
                        className={`speed-status-pill-small ${selectedDeliverySpeedMetrics.category.badgeClass}`}
                        style={{
                          background: selectedDeliverySpeedMetrics.category.bg,
                          color: selectedDeliverySpeedMetrics.category.color,
                          border: `1px solid ${selectedDeliverySpeedMetrics.category.border}`,
                          padding: '2px 8px',
                          borderRadius: '12px',
                          fontSize: '11px',
                          fontWeight: 700,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                        }}
                      >
                        <i className={`fas ${selectedDeliverySpeedMetrics.category.icon}`}></i>
                        {selectedDeliverySpeedMetrics.currentSpeed} km/h • {selectedDeliverySpeedMetrics.category.shortLabel}
                      </span>
                    </span>
                  </div>
                  <div className="panel-detail">
                    <span className="panel-detail-label">Trip Avg Speed:</span>
                    <span className="panel-detail-value">{selectedDeliverySpeedMetrics.avgSpeed} km/h</span>
                  </div>
                  <div className="panel-detail">
                    <span className="panel-detail-label">Peak Speed:</span>
                    <span className="panel-detail-value">{selectedDeliverySpeedMetrics.peakSpeed} km/h</span>
                  </div>
                  <div className="panel-detail">
                    <span className="panel-detail-label">Movement Status:</span>
                    <span className="panel-detail-value">{selectedDeliverySpeedMetrics.category.label}</span>
                  </div>

                  <div className="panel-divider"></div>

                  <div className="panel-timeline-title">DELIVERY TIMELINE</div>
                  <div className="panel-timeline-subtitle">Last Updated {formatDeliveryDate(selectedDelivery.updated_at)}</div>
                  <div className="panel-timeline">
                    {STATUS_STEPS.map((step, i) => {
                      const state = i < currentStepIndex ? 'completed' : i === currentStepIndex ? 'active' : '';
                      const time = timeForStep(step.key);
                      return (
                        <div className={`timeline-item ${state}`} key={step.key}>
                          <div className="timeline-marker">{state === 'completed' && <i className="fas fa-check"></i>}</div>
                          <div className="timeline-text">{step.label}</div>
                          {state === 'active' ? (
                            <div className="timeline-meta"><span className="timeline-tag">Current</span><span className="timeline-time">{time}</span></div>
                          ) : (
                            <div className="timeline-time">{time}</div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {(() => {
                    const isBroken = isDeliveryBrokenDown(selectedDelivery);
                    const breakdown = getBreakdownDetails(selectedDelivery);
                    const isInTransitNavigating = isBroken || selectedDelivery.is_relief || ['accepted', 'arrived_pickup', 'loading_cargo', 'out_for_delivery', 'arrived_dropoff', 'unloading_cargo', 'returning_to_hq'].includes(selectedDelivery.status);

                    return (
                      <>
                        {isBroken && breakdown && (() => {
                          const isCargoLoadedOnDisabled = ['loading_cargo', 'out_for_delivery', 'arrived_dropoff', 'unloading_cargo'].includes(selectedDelivery.status) || Boolean(selectedDelivery.cargo_loaded);

                          return (
                            <div
                              style={{
                                background: '#FEF2F2',
                                border: '1.5px solid #F87171',
                                borderRadius: '10px',
                                padding: '14px',
                                margin: '16px 0 12px',
                                boxShadow: '0 4px 12px rgba(220, 38, 38, 0.08)',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#991B1B', fontWeight: 800, fontSize: '13px' }}>
                                <i className="fas fa-exclamation-triangle" style={{ fontSize: '16px' }}></i>
                                {isCargoLoadedOnDisabled
                                  ? 'Decision Support: Breakdown On Route (Cargo Loaded — Transshipment Required)'
                                  : 'Decision Support: Breakdown En Route to Pick-up (Cargo NOT Loaded)'}
                              </div>
                              <div style={{ fontSize: '12px', color: '#7F1D1D', marginTop: '6px', lineHeight: '1.4' }}>
                                <strong>Breakdown Location:</strong> {breakdown.locationAddress}
                                <br />
                                <strong>Reported Issue:</strong> {breakdown.description}
                                <div style={{ marginTop: '6px', padding: '6px 8px', background: '#FEE2E2', borderRadius: '6px', fontSize: '11.5px' }}>
                                  {isCargoLoadedOnDisabled
                                    ? '⚠️ Cargo is stranded on the disabled vehicle. Re-assigning will dispatch a relief truck to the breakdown GPS for cargo transshipment before proceeding to drop-off.'
                                    : 'ℹ️ Vehicle broke down before reaching pick-up. No cargo is onboard. Re-assigning will dispatch a replacement truck directly to the customer pickup point.'}
                                </div>
                              </div>

                              <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                {canReassign ? (
                                  <button
                                    type="button"
                                    onClick={() => openReassignModal(selectedDelivery)}
                                    style={{
                                      width: '100%',
                                      padding: '9px 12px',
                                      background: '#DC2626',
                                      color: '#FFFFFF',
                                      border: 'none',
                                      borderRadius: '6px',
                                      fontWeight: 700,
                                      fontSize: '12.5px',
                                      cursor: 'pointer',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: '6px',
                                      boxShadow: '0 2px 4px rgba(220, 38, 38, 0.25)',
                                    }}
                                  >
                                    <i className="fas fa-truck-pickup"></i>{' '}
                                    {isCargoLoadedOnDisabled
                                      ? 'Re-assign (Dispatch Relief Truck to Breakdown Site)'
                                      : 'Re-assign (Dispatch Replacement Direct to Pick-up)'}
                                  </button>
                                ) : (
                                  <div
                                    style={{
                                      background: '#FEF3C7',
                                      border: '1px solid #FCD34D',
                                      borderRadius: '6px',
                                      padding: '8px 10px',
                                      fontSize: '11.5px',
                                      color: '#92400E',
                                      fontWeight: 600,
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: '6px',
                                    }}
                                  >
                                    <i className="fas fa-info-circle"></i> No drivers/vehicles currently available for relief. Immediate customer reschedule recommended.
                                  </div>
                                )}

                                <button
                                  type="button"
                                  onClick={() => openRescheduleModal(selectedDelivery)}
                                  style={{
                                    width: '100%',
                                    padding: '8px 12px',
                                    background: '#FFFFFF',
                                    color: '#B45309',
                                    border: '1px solid #FCD34D',
                                    borderRadius: '6px',
                                    fontWeight: 600,
                                    fontSize: '12px',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '6px',
                                  }}
                                >
                                  <i className="far fa-calendar-alt"></i> Propose Reschedule &amp; Notify Customer
                                </button>
                              </div>
                            </div>
                          );
                        })()}

                        {(() => {
                          const noShowInc = getActiveNoShowIncident(selectedDelivery);
                          const canReturnHq = !['completed', 'cancelled', 'rejected', 'returning_to_hq'].includes(selectedDelivery.status);
                          if (!noShowInc || !canReturnHq) return null;
                          const isCargoOnboard = ['loading_cargo', 'out_for_delivery', 'arrived_dropoff', 'unloading_cargo'].includes(selectedDelivery.status);
                          return (
                            <div
                              style={{
                                background: '#FFFBEB',
                                border: '1.5px solid #F59E0B',
                                borderRadius: '10px',
                                padding: '14px',
                                margin: '14px 0 12px',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#92400E', fontWeight: 800, fontSize: '13px' }}>
                                <i className="fas fa-user-slash" style={{ fontSize: '15px' }}></i>
                                <span>
                                  {isCargoOnboard
                                    ? 'Customer / Receiver No-Show at Drop-off (Cargo Onboard)'
                                    : 'Customer / Contact Person No-Show at Pickup'}
                                </span>
                              </div>
                              <div style={{ fontSize: '12px', color: '#78350F', marginTop: '6px', lineHeight: '1.45' }}>
                                <strong>Driver Report:</strong> {noShowInc.description || 'Customer/contact person could not be reached.'}
                                <div style={{ marginTop: '6px', padding: '6px 8px', background: '#FEF3C7', borderRadius: '6px', fontSize: '11.5px' }}>
                                  {isCargoOnboard
                                    ? 'Do not leave cargo unattended. Instruct driver to return cargo safely to HJY HQ warehouse for holding/redelivery.'
                                    : 'Truck is empty at pickup. Instruct driver to return to HQ or propose a rescheduled pickup date.'}
                                </div>
                              </div>
                              <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <button
                                  type="button"
                                  disabled={noShowActionLoading}
                                  onClick={() => handleNoShowReturnToHq(selectedDelivery)}
                                  style={{
                                    width: '100%',
                                    padding: '9px 12px',
                                    background: '#D97706',
                                    color: '#FFFFFF',
                                    border: 'none',
                                    borderRadius: '6px',
                                    fontWeight: 700,
                                    fontSize: '12px',
                                    cursor: noShowActionLoading ? 'not-allowed' : 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '6px',
                                  }}
                                >
                                  <i className="fas fa-warehouse"></i>
                                  {noShowActionLoading
                                    ? 'Updating...'
                                    : isCargoOnboard
                                    ? 'Return Cargo to HQ Warehouse (No-Show)'
                                    : 'Return Truck to HQ (No-Show)'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openRescheduleModal(selectedDelivery)}
                                  style={{
                                    width: '100%',
                                    padding: '8px 12px',
                                    background: '#FFFFFF',
                                    color: '#B45309',
                                    border: '1px solid #FCD34D',
                                    borderRadius: '6px',
                                    fontWeight: 600,
                                    fontSize: '12px',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '6px',
                                  }}
                                >
                                  <i className="far fa-calendar-alt"></i> Propose Reschedule Instead
                                </button>
                              </div>
                            </div>
                          );
                        })()}

                        {isInTransitNavigating && (
                          <button
                            className="btn-view-location"
                            onClick={openMapModal}
                            style={isBroken ? { background: '#B91C1C', borderColor: '#DC2626' } : {}}
                          >
                            <i className={isBroken ? 'fas fa-map-marked-alt' : 'fas fa-map-marker-alt'}></i>{' '}
                            {isBroken ? 'View Breakdown Location & Live Map' : 'View Live Location'}
                          </button>
                        )}
                      </>
                    );
                  })()}
                </>
              )}
            </div>
          </>
        )}
      </div>
      {selectedDelivery && selectedDelivery.status !== 'completed' && viewTab !== 'completed' && (
        <div className="panel-overlay active" onClick={closeDeliveryPanel}></div>
      )}

      {/* Centered Modal for Completed Deliveries */}
      <CompletedDeliveryDetailsModal
        delivery={selectedDelivery && (selectedDelivery.status === 'completed' || viewTab === 'completed') ? selectedDelivery : null}
        onClose={closeDeliveryPanel}
        onOpenReceipt={(del) => openReceiptModal(del, true)}
      />

      {/* Map View Modal */}
      {showMapModal && selectedDelivery && (
        <>
          <div className="map-modal-overlay active" onClick={closeMapModal}></div>
          <div className="map-modal active">
            <div className="map-modal-header">
              <div className="map-header-info">
                <div className="map-header-id">{deliveryCode(selectedDelivery.delivery_id)}</div>
                <div className="map-header-name">{selectedDelivery.request?.customer?.full_name}</div>
              </div>
              <button className="map-back-btn" onClick={closeMapModal}><i className="fas fa-arrow-left"></i></button>
            </div>
            <div className="map-modal-body">
              <div className="map-info-card">
                {isDeliveryBrokenDown(selectedDelivery) && (() => {
                  const bd = getBreakdownDetails(selectedDelivery);
                  return (
                    <div className="map-section" style={{ borderLeft: '4px solid #dc2626', background: '#FEF2F2', padding: '12px', borderRadius: '8px', marginBottom: '14px', boxShadow: '0 1px 4px rgba(220,38,38,0.1)' }}>
                      <div style={{ fontWeight: 800, fontSize: '13px', color: '#991B1B', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <i className="fas fa-exclamation-triangle"></i>
                        <span>Decision Support: Vehicle Breakdown</span>
                      </div>
                      <p style={{ margin: '6px 0 8px 0', fontSize: '11.5px', color: '#7F1D1D', lineHeight: '1.4' }}>
                        Truck is disabled due to <strong>{bd.incidentType || 'VEHICLE BREAKDOWN'}</strong>.
                      </p>
                      {bd.description && (
                        <div style={{ fontSize: '11px', color: '#991B1B', marginBottom: '8px', background: '#FEE2E2', padding: '4px 8px', borderRadius: '4px' }}>
                          <strong>Issue:</strong> {bd.description}
                        </div>
                      )}
                      <div style={{ fontSize: '11px', color: '#7F1D1D', marginBottom: '10px' }}>
                        System recommended contingency actions:
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        <button
                          type="button"
                          onClick={() => {
                            closeMapModal();
                            openReassignModal(selectedDelivery);
                          }}
                          style={{
                            width: '100%',
                            padding: '8px 10px',
                            background: '#DC2626',
                            color: '#FFFFFF',
                            border: 'none',
                            borderRadius: '6px',
                            fontWeight: 700,
                            fontSize: '11.5px',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '6px',
                            boxShadow: '0 2px 4px rgba(220, 38, 38, 0.25)',
                          }}
                        >
                          <i className="fas fa-truck-pickup"></i> Re-assign (Dispatch Relief Truck)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            closeMapModal();
                            openRescheduleModal(selectedDelivery);
                          }}
                          style={{
                            width: '100%',
                            padding: '7px 10px',
                            background: '#FFFFFF',
                            color: '#B45309',
                            border: '1px solid #FCD34D',
                            borderRadius: '6px',
                            fontWeight: 600,
                            fontSize: '11px',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '6px',
                          }}
                        >
                          <i className="far fa-calendar-alt"></i> Re-schedule Delivery Instead
                        </button>
                      </div>
                    </div>
                  );
                })()}
                <div className="map-section">
                  <div className="map-section-title"><i className="fas fa-truck"></i> Delivery Details</div>
                  <div className="map-detail-row">
                    <span className="map-detail-label">Status:</span>
                    <span className={`map-status-badge ${statusBadgeClass(selectedDelivery)}`}>
                      {isDeliveryDelayed(selectedDelivery) && <i className="fas fa-exclamation-triangle" style={{ marginRight: '5px', fontSize: '11px' }}></i>}
                      {statusLabel(selectedDelivery)}
                    </span>
                  </div>
                  {isDeliveryDelayed(selectedDelivery) && (() => {
                    const delayInfo = getDelayDetails(selectedDelivery);
                    if (!delayInfo) return null;
                    return (
                      <div className="map-detail-row">
                        <span className="map-detail-label">Duration:</span>
                        <span className="map-detail-value" style={{ color: '#EF4444', fontWeight: 600 }}>
                          <i className="far fa-clock" style={{ marginRight: '4px' }}></i>
                          {delayInfo.fullLabel}
                        </span>
                      </div>
                    );
                  })()}
                  <div className="map-detail-row"><span className="map-detail-label">Vehicle:</span><span className="map-detail-value">{selectedDelivery.vehicle ? `${selectedDelivery.vehicle.model} – ${selectedDelivery.vehicle.plate_number}` : 'Unassigned'}</span></div>
                  <div className="map-detail-row"><span className="map-detail-label">Distance:</span><span className="map-detail-value">{selectedDelivery.request?.distance_km ? `${selectedDelivery.request.distance_km} kilometers` : '—'}</span></div>
                  <div className="map-detail-row"><span className="map-detail-label">ETA:</span><span className="map-detail-value">{eta || 'Calculating...'}</span></div>
                  <div className="map-detail-row">
                    <span className="map-detail-label">Speed:</span>
                    <span className="map-detail-value" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                      <span
                        style={{
                          padding: '2px 8px',
                          borderRadius: '12px',
                          fontSize: '11px',
                          fontWeight: 700,
                          background: selectedDeliverySpeedMetrics.category.bg,
                          color: selectedDeliverySpeedMetrics.category.color,
                          border: `1px solid ${selectedDeliverySpeedMetrics.category.border}`,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                        }}
                      >
                        <i className={`fas ${selectedDeliverySpeedMetrics.category.icon}`}></i>
                        {selectedDeliverySpeedMetrics.currentSpeed} km/h • {selectedDeliverySpeedMetrics.category.shortLabel}
                      </span>
                    </span>
                  </div>
                </div>
                <div className="map-section">
                  <div className="map-section-title"><i className="fas fa-map-marker-alt"></i> Location</div>
                  <div className="map-location-row"><span className="map-location-label">Pick-up:</span><span className="map-location-value">{selectedDelivery.request?.pickup_address || '—'}</span></div>
                  <div className="map-location-row"><span className="map-location-label">Drop-off:</span><span className="map-location-value">{selectedDelivery.request?.dropoff_address || '—'}</span></div>
                </div>
                <div className="map-section">
                  <div className="map-section-title"><i className="fas fa-user"></i> Driver Info</div>
                  {selectedDelivery.driver?.user ? (
                    <div className="map-driver-card">
                      <img
                        src={selectedDelivery.driver.user.profile_photo_url || '/images/defaultavatar.png'}
                        alt="Driver"
                        className="map-driver-avatar"
                        onError={(e) => { e.currentTarget.src = '/images/defaultavatar.png'; }}
                      />
                      <div className="map-driver-info" style={{ width: '100%' }}>
                        <div className="map-driver-name">{selectedDelivery.driver.user.full_name}</div>
                        <div className="map-driver-contact">Contact Number: {selectedDelivery.driver.user.phone || '—'}</div>
                        <div className="map-driver-lastseen" style={{ color: '#64748b', fontSize: '11px', marginTop: '4px' }}>
                          {latestDriverLocation ? (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                              <span style={{ display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%', background: selectedDeliverySpeedMetrics.category.color, boxShadow: `0 0 6px ${selectedDeliverySpeedMetrics.category.color}` }}></span>
                              Live GPS • {selectedDeliverySpeedMetrics.currentSpeed} km/h • {formatRelativeTime(latestDriverLocation.timestamp)}
                            </span>
                          ) : (
                            <span style={{ color: '#94a3b8' }}>Waiting for driver GPS signal...</span>
                          )}
                        </div>
                        {latestDriverLocation && (
                          <div style={{ marginTop: '6px', fontSize: '10.5px', background: '#f1f5f9', padding: '4px 8px', borderRadius: '6px', color: '#334155', fontFamily: 'monospace' }}>
                            <div>📍 {latestDriverLocation.lat.toFixed(5)}, {latestDriverLocation.lng.toFixed(5)} • {selectedDeliverySpeedMetrics.currentSpeed} km/h</div>
                            <div style={{ color: '#64748b', fontSize: '10px', marginTop: '2px' }}>
                              📡 {sortedTracking.length} GPS ping{sortedTracking.length === 1 ? '' : 's'} • Avg: {selectedDeliverySpeedMetrics.avgSpeed} km/h • Peak: {selectedDeliverySpeedMetrics.peakSpeed} km/h
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <p style={{ color: '#888' }}>No driver assigned.</p>
                  )}
                </div>

                {detectedHazards.length > 0 && (
                  <div className="map-section" style={{ borderLeft: '3.5px solid #dc2626', paddingLeft: '10px' }}>
                    <div className="map-section-title" style={{ color: '#dc2626' }}>
                      <i className="fas fa-exclamation-triangle"></i> Route Hazards ({detectedHazards.length})
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '6px' }}>
                      {detectedHazards.map((zone) => (
                        <div key={zone.id} style={{ background: '#fef2f2', padding: '6px 8px', borderRadius: '6px', border: '1px solid #fecaca' }}>
                          <div style={{ fontWeight: '700', fontSize: '11.5px', color: '#991b1b', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span>{zone.name} {zone.region ? <span style={{ fontWeight: 500, fontSize: '10px', color: '#b91c1c', opacity: 0.85 }}>({zone.region})</span> : ''}</span>
                            <span style={{ fontSize: '9px', fontWeight: 800, textTransform: 'uppercase', color: zone.severity === 'critical' ? '#dc2626' : '#ea580c' }}>
                              {zone.severity}
                            </span>
                          </div>
                          <div style={{ fontSize: '11px', color: '#4b5563', marginTop: '2px', lineHeight: '1.3' }}>
                            {zone.advisory || zone.description}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <ViewLocationMap
                pickupAddress={selectedDelivery.request?.pickup_address}
                pickupLat={selectedDelivery.request?.pickup_lat}
                pickupLng={selectedDelivery.request?.pickup_lng}
                dropoffAddress={selectedDelivery.request?.dropoff_address}
                dropoffLat={selectedDelivery.request?.dropoff_lat}
                dropoffLng={selectedDelivery.request?.dropoff_lng}
                driverLocation={latestDriverLocation}
                trackingHistory={sortedTracking}
                deliveryStatus={selectedDelivery.status}
                driverName={selectedDelivery.driver?.user?.full_name}
                driverPhone={selectedDelivery.driver?.user?.phone}
                vehiclePlate={selectedDelivery.vehicle ? `${selectedDelivery.vehicle.model} (${selectedDelivery.vehicle.plate_number})` : ''}
                breakdownLocation={isDeliveryBrokenDown(selectedDelivery) ? getBreakdownDetails(selectedDelivery) : null}
                onEtaChange={setEta}
                onDangerZonesDetected={setDetectedHazards}
              />
            </div>
          </div>
        </>
      )}

      <RescheduleProposalModal
        target={rescheduleTarget}
        forecast={forecast}
        availableDrivers={availableDrivers}
        availableVehicles={availableVehicles}
        selectedDriverId={rescheduleDriverId}
        setSelectedDriverId={setRescheduleDriverId}
        selectedVehicleId={rescheduleVehicleId}
        setSelectedVehicleId={setRescheduleVehicleId}
        rescheduleDate={rescheduleDate}
        setRescheduleDate={setRescheduleDate}
        rescheduleSlot={rescheduleSlot}
        setRescheduleSlot={setRescheduleSlot}
        remarks={rescheduleRemarks}
        setRemarks={setRescheduleRemarks}
        submitting={rescheduleSubmitting}
        errorMsg={rescheduleErrorMsg}
        successMsg={rescheduleSuccessMsg}
        onClose={() => setRescheduleTarget(null)}
        onSubmit={handleSendRescheduleProposal}
      />

      <ReassignDriverModal
        target={reassignTarget}
        availableDrivers={availableDrivers}
        availableVehicles={availableVehicles}
        selectedDriverId={reassignDriverId}
        setSelectedDriverId={setReassignDriverId}
        selectedVehicleId={reassignVehicleId}
        setSelectedVehicleId={setReassignVehicleId}
        remarks={reassignRemarks}
        setRemarks={setReassignRemarks}
        submitting={reassignSubmitting}
        errorMsg={reassignError}
        successMsg={reassignSuccessMsg}
        onClose={() => setReassignTarget(null)}
        onSubmit={handleConfirmReassign}
      />

      <DelayActionModal
        isOpen={delayActionModalOpen}
        mode={delayActionMode}
        delivery={delayActionTarget}
        onClose={() => {
          setDelayActionModalOpen(false);
          setDelayActionTarget(null);
        }}
        onSubmitSuccess={handleDelayActionSuccess}
        api={api}
      />

      <CollectionReceiptModal
        isOpen={receiptModalOpen}
        delivery={receiptModalDelivery}
        readOnly={receiptModalReadOnly}
        onClose={() => {
          setReceiptModalOpen(false);
          setReceiptModalDelivery(null);
          setReceiptModalReadOnly(false);
        }}
        onSuccess={handleReceiptSuccess}
      />

      {inspectionModalOpen && selectedDelivery && (
        <div
          onClick={() => setInspectionModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            zIndex: 1350,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            style={{
              width: '100%',
              maxWidth: 820,
              maxHeight: '88vh',
              background: '#F8FAFC',
              borderRadius: 14,
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 24px 48px rgba(0, 0, 0, 0.3)',
            }}
          >
            <div
              style={{
                background: '#1E293B',
                color: '#FFFFFF',
                padding: '14px 20px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <i className="fas fa-clipboard-check" style={{ color: '#38BDF8', fontSize: 18 }}></i>
                <div>
                  <h3 style={{ margin: 0, fontSize: 15.5, fontWeight: 700, color: '#FFFFFF' }}>
                    Inspection Activities &amp; Photos
                  </h3>
                  <div style={{ fontSize: 11.5, color: '#94A3B8', marginTop: 2 }}>
                    {deliveryCode(selectedDelivery.delivery_id)} • Real-time Pre-Trip, Cargo &amp; Post-Trip Records
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectionModalOpen(false)}
                style={{
                  background: 'rgba(255, 255, 255, 0.12)',
                  border: 'none',
                  color: '#FFFFFF',
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  cursor: 'pointer',
                  fontSize: 15,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                aria-label="Close"
              >
                <i className="fas fa-times"></i>
              </button>
            </div>
            <div style={{ padding: '4px 20px 20px', overflowY: 'auto' }}>
              <InspectionActivitiesSection
                checklists={selectedDelivery.checklists}
                deliveryCode={deliveryCode(selectedDelivery.delivery_id)}
                compact={false}
                dark={false}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default DeliveryPage;
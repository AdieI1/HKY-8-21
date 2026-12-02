import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Dimensions,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import MapModal from "./MapModal";
import SuccessRequest from "./SuccessRequest";
import CargoSection from "./sections/CargoSection";
import DeliverySection from "./sections/DeliverySection";
import OverviewSection from "./sections/OverviewSection";
import PaymentSection from "./sections/PaymentSection";
import { createDeliveryRequest, getMyRewardStatus, getRouteDistance } from "../services/api";
import {
  saveActiveProgress,
  getActiveProgress,
  clearActiveProgress,
  saveDraft,
  deleteDraft,
} from "../services/drafts";
import { useTheme } from "../context/ThemeContext";

const { width, height } = Dimensions.get("window");

export default function RequestSheet({
  initialDraft = null,
  vipReward: externalVipReward = null,
  onClose,
  onDraftSaved,
  onRequestCreated,
}) {
  const isSmallScreen = width < 360;
  const { isDark, colors } = useTheme();

  const [mapVisible, setMapVisible] = useState(false);
  const [activeField, setActiveField] = useState(null);
  const [requestComplete, setRequestComplete] =
    useState(false);

  const [pickup, setPickup] = useState(null);
  const [dropoff, setDropoff] = useState(null);
  const [receiverName, setReceiverName] = useState("");
  const [receiverPhone, setReceiverPhone] = useState("");
  const [driverNotes, setDriverNotes] = useState("");
  const [locationPhoto, setLocationPhoto] = useState(null);
  const [cargo, setCargo] = useState({});
  const [payment, setPayment] = useState({});
  const [distanceKm, setDistanceKm] = useState(0);
  const [distanceLoading, setDistanceLoading] = useState(false);
  const [schedule, setSchedule] = useState({ isScheduled: false, date: '', timeSlot: '' });
  const [reviewVisible, setReviewVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [vipReward, setVipReward] = useState(externalVipReward);
  const [useVipVoucher, setUseVipVoucher] = useState(false);

  useEffect(() => {
    if (externalVipReward !== null) {
      setVipReward(externalVipReward);
      return;
    }
    let active = true;
    getMyRewardStatus()
      .then((res) => {
        if (active && res?.customer_vip) {
          setVipReward(res.customer_vip);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [externalVipReward]);

  // Restore initial draft or in-progress crash-recovery data
  useEffect(() => {
    let active = true;
    if (initialDraft) {
      if (initialDraft.pickupObj) setPickup(initialDraft.pickupObj);
      else if (initialDraft.pickup && typeof initialDraft.pickup === 'object') setPickup(initialDraft.pickup);
      if (initialDraft.dropoffObj) setDropoff(initialDraft.dropoffObj);
      else if (initialDraft.dropoff && typeof initialDraft.dropoff === 'object') setDropoff(initialDraft.dropoff);
      if (initialDraft.receiverName) setReceiverName(initialDraft.receiverName);
      else if (initialDraft.receiver_name) setReceiverName(initialDraft.receiver_name);
      if (initialDraft.receiverPhone) setReceiverPhone(initialDraft.receiverPhone);
      else if (initialDraft.receiver_phone) setReceiverPhone(initialDraft.receiver_phone);
      if (initialDraft.driverNotes) setDriverNotes(initialDraft.driverNotes);
      else if (initialDraft.driver_notes) setDriverNotes(initialDraft.driver_notes);
      if (initialDraft.locationPhoto) setLocationPhoto(initialDraft.locationPhoto);
      if (initialDraft.cargo) setCargo(initialDraft.cargo);
      if (initialDraft.payment) setPayment(initialDraft.payment);
      if (initialDraft.schedule) setSchedule(initialDraft.schedule);
    } else {
      getActiveProgress().then((progress) => {
        if (active && progress) {
          if (progress.pickup) setPickup(progress.pickup);
          if (progress.dropoff) setDropoff(progress.dropoff);
          if (progress.receiverName) setReceiverName(progress.receiverName);
          if (progress.receiverPhone) setReceiverPhone(progress.receiverPhone);
          if (progress.driverNotes) setDriverNotes(progress.driverNotes);
          if (progress.locationPhoto) setLocationPhoto(progress.locationPhoto);
          if (progress.cargo) setCargo(progress.cargo);
          if (progress.payment) setPayment(progress.payment);
          if (progress.schedule) setSchedule(progress.schedule);
          if (progress.distanceKm) setDistanceKm(progress.distanceKm);
        }
      });
    }
    return () => {
      active = false;
    };
  }, [initialDraft]);

  // Auto-save form fields in progress so crashes/exits preserve user data
  useEffect(() => {
    const hasData = pickup || dropoff || receiverName || receiverPhone || driverNotes || locationPhoto || cargo.cargoName || cargo.cargoType || cargo.weight;
    if (hasData) {
      const timer = setTimeout(() => {
        saveActiveProgress({
          pickup,
          dropoff,
          receiverName,
          receiverPhone,
          driverNotes,
          locationPhoto,
          cargo,
          payment,
          schedule,
          distanceKm,
        });
      }, 400);
      return () => clearTimeout(timer);
    }
  }, [pickup, dropoff, receiverName, receiverPhone, driverNotes, locationPhoto, cargo, payment, schedule, distanceKm]);

  const pricing = useMemo(() => {
    const distanceFee = Number(distanceKm || 0) * 80;
    const weightFee = Number(cargo.weight || 0);
    const laborFee = 800;
    const subtotal = distanceFee + weightFee + laborFee;
    const minTrip = Number(vipReward?.min_trip_amount || 1500);
    const eligible = Boolean(vipReward?.is_vip && vipReward?.available_this_month && subtotal >= minTrip);
    const voucherDiscount = eligible && useVipVoucher
      ? Math.min(Number(vipReward?.voucher_amount || 0), subtotal)
      : 0;
    return {
      distanceFee,
      weightFee,
      laborFee,
      subtotal,
      voucherDiscount,
      voucherCode: voucherDiscount > 0 ? vipReward?.voucher_code : null,
      total: Math.max(0, subtotal - voucherDiscount),
    };
  }, [distanceKm, cargo.weight, vipReward, useVipVoucher]);

  useEffect(() => {
    const minTrip = Number(vipReward?.min_trip_amount || 1500);
    if (useVipVoucher && (!vipReward?.is_vip || !vipReward?.available_this_month || pricing.subtotal < minTrip)) {
      setUseVipVoucher(false);
    }
  }, [useVipVoucher, vipReward, pricing.subtotal]);

  useEffect(() => {
    if (!pickup || !dropoff) {
      setDistanceKm(0);
      return;
    }

    let active = true;
    setDistanceLoading(true);
    getRouteDistance(pickup, dropoff)
      .then((distance) => active && setDistanceKm(distance))
      .catch((error) => active && Alert.alert("Unable to Calculate Distance", error.message))
      .finally(() => active && setDistanceLoading(false));

    return () => { active = false; };
  }, [pickup, dropoff]);

  const handleCargoChange = useCallback((value) => setCargo(value), []);
  const handlePaymentChange = useCallback((value) => setPayment(value), []);

  const buildPayload = (isDraft) => {
    const fragilityMap = {
      Standard: "low",
      Normal: "low",
      Fragile: "medium",
      "Extremely Fragile": "high",
      Perishable: "perishable",
    };
    const paymentTermMap = { half: "downpayment", full: "full" };
    const paymentMethodMap = { bank: "bank_transfer", cash: "cash" };

    return {
      item_name: cargo.cargoName || null,
      cargo_type: cargo.cargoType || null,
      fragility: fragilityMap[cargo.fragility] || null,
      weight: cargo.weight ? Number(cargo.weight) : null,
      service_type: cargo.serviceType || "standard",
      container_number: cargo.containerNumber || null,
      seal_number: cargo.sealNumber || null,
      item_permit: cargo.permit || null,
      item_permit_type: cargo.permitType || null,
      pickup_address: pickup?.address || null,
      pickup_lat: pickup?.latitude ?? null,
      pickup_lng: pickup?.longitude ?? null,
      dropoff_address: dropoff?.address || null,
      dropoff_lat: dropoff?.latitude ?? null,
      dropoff_lng: dropoff?.longitude ?? null,
      receiver_name: receiverName || null,
      receiver_phone: receiverPhone || null,
      driver_notes: driverNotes?.trim() || null,
      location_photo: locationPhoto || null,
      distance_km: distanceKm,
      total_price: pricing.total,
      payment_term: paymentTermMap[payment.paymentTerm] || null,
      payment_method: paymentMethodMap[payment.method] || null,
      payment_receipt: payment.receipt || null,
      is_scheduled: schedule.isScheduled,
      scheduled_date: schedule.isScheduled ? schedule.date : null,
      scheduled_time_slot: schedule.isScheduled ? schedule.timeSlot : null,
      apply_vip_voucher: Boolean(!isDraft && useVipVoucher && pricing.voucherDiscount > 0),
      is_draft: isDraft,
    };
  };

  const openMap = (type) => {
    setActiveField(type);
    setMapVisible(true);
  };

  const handleConfirm = (payload) => {
    if (!payload) return;

    if (payload.type === "pickup") {
      setPickup(payload.data);
    }

    if (payload.type === "dropoff") {
      setDropoff(payload.data);
    }

    setMapVisible(false);
  };

  const handleComplete = () => {
    if (distanceLoading) {
      Alert.alert("Calculating Distance", "Please wait for the OSRM route calculation.");
      return;
    }
    setReviewVisible(true);
  };

  const handleConfirmRequest = async () => {
    try {
      setSubmitting(true);
      await createDeliveryRequest(buildPayload(false));
      await clearActiveProgress();
      if (initialDraft?.id || initialDraft?.backendRequestId) {
        await deleteDraft(initialDraft.id || `SERVER-${initialDraft.backendRequestId}`);
      }
      setReviewVisible(false);
      setRequestComplete(true);
      onRequestCreated?.();
    } catch (error) {
      Alert.alert("Unable to Create Request", error?.message || "Complete all required fields.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleViewDelivery = () => {
    onClose();
  };

  const handleReturnHome = () => {
    setRequestComplete(false);
    onClose();
  };

  const handleSaveDraft = async () => {
    try {
      setSubmitting(true);
      await saveDraft({
        id: initialDraft?.id,
        pickup,
        dropoff,
        receiverName,
        receiverPhone,
        driverNotes,
        locationPhoto,
        cargo,
        payment,
        schedule,
        distanceKm,
        backendPayload: buildPayload(true),
      });

      if (onDraftSaved) {
        onDraftSaved();
      }

      onClose();
    } catch (error) {
      Alert.alert("Unable to Save Draft", error?.message || "Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (requestComplete) {
    return (
      <View style={styles.container}>
        <SuccessRequest
          onViewDelivery={handleViewDelivery}
          onReturnHome={handleReturnHome}
        />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.card }]}>
      <View style={styles.headerContainer}>
        <TouchableOpacity
          onPress={onClose}
          style={styles.closeBtn}
        >
          <Text style={[styles.closeText, { color: colors.textMuted }]}>
            ✕
          </Text>
        </TouchableOpacity>

        <View style={styles.headerCenter}>
          <Text
            style={[
              styles.title,
              isSmallScreen && { fontSize: 20 },
            ]}
          >
            Schedule Delivery
          </Text>

          <Text style={[styles.subtitle, { color: colors.textMuted }]}>
            Enter the required details to schedule a
            delivery.
          </Text>
        </View>

        <View style={[styles.divider, { backgroundColor: colors.divider }]} />
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <CargoSection value={cargo} onChange={handleCargoChange} />

        <DeliverySection
          pickup={pickup}
          dropoff={dropoff}
          onOpenMap={openMap}
          schedule={schedule}
          onScheduleChange={setSchedule}
          receiverName={receiverName}
          receiverPhone={receiverPhone}
          onReceiverChange={(key, val) => {
            if (key === "receiverName") setReceiverName(val);
            if (key === "receiverPhone") setReceiverPhone(val);
          }}
          driverNotes={driverNotes}
          locationPhoto={locationPhoto}
          onDriverNotesChange={setDriverNotes}
          onLocationPhotoChange={setLocationPhoto}
        />

        <OverviewSection
          distanceKm={distanceKm}
          weightKg={cargo.weight}
          pricing={pricing}
          vipReward={vipReward}
          useVipVoucher={useVipVoucher}
          onToggleVipVoucher={() => setUseVipVoucher((prev) => !prev)}
          reviewVisible={reviewVisible}
          reviewDetails={{
            serviceType: cargo.serviceType || "standard",
            containerNumber: cargo.containerNumber,
            sealNumber: cargo.sealNumber,
            cargo: cargo.cargoName || cargo.cargoType,
            fragility: cargo.fragility,
            pickup: pickup?.address,
            dropoff: dropoff?.address,
            receiverName,
            receiverPhone,
          }}
          onCloseReview={() => setReviewVisible(false)}
          onConfirm={handleConfirmRequest}
          submitting={submitting}
        />

        <PaymentSection value={payment} onChange={handlePaymentChange} total={pricing.total} />

        <View style={styles.buttonContainer}>
          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={handleComplete}
            disabled={submitting}
            activeOpacity={0.8}
          >
            <Text style={styles.primaryText}>
              Complete
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.secondaryBtn}
            onPress={handleSaveDraft}
            disabled={submitting}
            activeOpacity={0.8}
          >
            <Text style={styles.secondaryText}>
              Save as Draft
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>

      <MapModal
        visible={mapVisible}
        onClose={() => setMapVisible(false)}
        onConfirm={handleConfirm}
        mode={activeField}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#F4F5F7",
    borderTopLeftRadius: width * 0.06,
    borderTopRightRadius: width * 0.06,
    overflow: "hidden",
  },

  headerContainer: {
    paddingTop: height * 0.02,
    paddingBottom: height * 0.0006,
    alignItems: "center",
  },

  headerCenter: {
    alignItems: "center",
    width: "100%",
    paddingHorizontal: width * 0.05,
  },

  closeBtn: {
    position: "absolute",
    right: 10,
    top: 10,
    padding: 6,
  },

  closeText: {
    fontSize: width * 0.05,
    color: "#999",
  },

  title: {
    fontSize: width * 0.065,
    fontWeight: "700",
    color: "#E53935",
    textAlign: "center",
  },

  subtitle: {
    fontSize: width * 0.03,
    color: "#555",
    marginTop: 4,
    textAlign: "center",
    marginBottom: 10,
  },

  divider: {
    height: 1,
    width: "100%",
    backgroundColor: "#d8d1d1",
    marginTop: height * 0.01,
  },

  scrollContent: {
    paddingHorizontal: width * 0.04,
    paddingTop: height * 0.01,
    paddingBottom: height * 0.08,
  },

  buttonContainer: {
    marginTop: height * 0.02,
    gap: 12,
  },

  primaryBtn: {
    backgroundColor: "#E53935",
    paddingVertical: height * 0.018,
    borderRadius: width * 0.03,
    alignItems: "center",
  },

  primaryText: {
    color: "#fff",
    fontWeight: "700",
    fontSize: width * 0.04,
  },

  secondaryBtn: {
    backgroundColor: "#9E9E9E",
    paddingVertical: height * 0.018,
    borderRadius: width * 0.03,
    alignItems: "center",
  },

  secondaryText: {
    color: "#fff",
    fontWeight: "600",
    fontSize: width * 0.04,
  },
});
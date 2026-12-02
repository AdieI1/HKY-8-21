import {
  StyleSheet,
  View,
  Text,
  Modal,
  ActivityIndicator,
  Alert,
  TouchableOpacity,
} from "react-native";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useFocusEffect } from "@react-navigation/native";
import Ionicons from "@expo/vector-icons/Ionicons";

import NavigationInfoSheet from "../../components/navigation/NavigationInfoSheet";
import NavigationHeader from "../../components/navigation/NavigationHeader";
import NavigationRoutePreview from "../../components/navigation/NavigationRoutePreview";
import NavigationMap from "../../components/navigation/NavigationMap";
import WeatherRouteAdvisory from "../../components/navigation/WeatherRouteAdvisory";
import {
  getDelivery,
  markDeliveryArrivedAtHq,
  updateDeliveryLocation,
  updateDriverDeliveryStatus,
  clearActiveAcceptedDeliveryId,
} from "../../services/api";
import {
  DEFAULT_HQ_COORDINATES,
  haversineDistanceKm,
} from "../utils/routeService";

const statusToNavigationState = (status, deliveryObj = null) => {
  if (status === "returning_to_hq") {
    return deliveryObj?.hq_arrived_at ? "completed" : "returning_to_hq";
  }

  const states = {
    assigned: "preview",
    accepted: "in_transit_pickup",
    arrived_pickup: "arrived_pickup",
    loading_cargo: "loading",
    out_for_delivery: "in_transit_dropoff",
    arrived_dropoff: "arrived_dropoff",
    unloading_cargo: "unloading",
    returning_to_hq: "returning_to_hq",
    completed: "completed",
  };

  return states[status] || "preview";
};

const formatMoney = (value) =>
  `₱${Number(value || 0).toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

export default function Navigation() {
  const router = useRouter();
  const { deliveryId } = useLocalSearchParams();

  const [navigationState, setNavigationState] = useState("preview");
  const [showCompleted, setShowCompleted] = useState(false);
  const [backendDelivery, setBackendDelivery] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeHazardAlert, setActiveHazardAlert] = useState(null);
  const [routeMetrics, setRouteMetrics] = useState(null);
  const [isPodOpen, setIsPodOpen] = useState(false);
  const [isNearHq, setIsNearHq] = useState(false);
  const [hqDistanceMeters, setHqDistanceMeters] = useState(null);

  const navigationStateRef = useRef(navigationState);
  navigationStateRef.current = navigationState;
  const hqArrivalTriggeredRef = useRef(false);
  const initialLoadedRef = useRef(false);
  const returnToHqNotifiedRef = useRef(false);
  const cancelledHandledRef = useRef(false);

  const applySyncedDelivery = useCallback(
    (data, { isInitial = false } = {}) => {
      if (!data) return;
      setBackendDelivery(data);

      const serverStatus = String(data.status || "").toLowerCase();
      const mappedState = statusToNavigationState(serverStatus, data);

      if (isInitial) {
        initialLoadedRef.current = true;
        if (mappedState === "returning_to_hq") {
          returnToHqNotifiedRef.current = true;
        }
        setNavigationState(mappedState);
        return;
      }

      if (serverStatus === "cancelled" || serverStatus === "rejected") {
        if (!cancelledHandledRef.current) {
          cancelledHandledRef.current = true;
          clearActiveAcceptedDeliveryId().catch(() => {});
          Alert.alert(
            "Delivery Cancelled",
            "This delivery has been cancelled by dispatch. Returning to Home.",
            [
              {
                text: "OK",
                onPress: () => router.replace("/(tabs)/home"),
              },
            ]
          );
        }
        return;
      }

      // Live override: Dispatch switched trip to Return to HQ (e.g. Customer No-Show)
      if (
        mappedState === "returning_to_hq" &&
        navigationStateRef.current !== "returning_to_hq" &&
        navigationStateRef.current !== "completed"
      ) {
        setIsPodOpen(false);
        setNavigationState("returning_to_hq");
        const hasPod = Boolean(data.proof_of_delivery_path || data.proof_of_delivery_url);
        if (!hasPod && !returnToHqNotifiedRef.current) {
          returnToHqNotifiedRef.current = true;
          Alert.alert(
            "Return to HQ Instructed",
            "Dispatch has switched this trip to Return to HQ (Customer No-Show). Loading/unloading steps have been skipped — follow the route back to HJY Headquarters."
          );
        }
        return;
      }

      if (
        mappedState === "completed" &&
        navigationStateRef.current !== "completed"
      ) {
        setIsPodOpen(false);
        setNavigationState("completed");
      }
    },
    [router]
  );

  useEffect(() => {
    let active = true;
    initialLoadedRef.current = false;
    returnToHqNotifiedRef.current = false;
    cancelledHandledRef.current = false;
    hqArrivalTriggeredRef.current = false;

    getDelivery(deliveryId)
      .then((data) => {
        if (!active) return;
        applySyncedDelivery(data, { isInitial: true });
      })
      .catch((error) => {
        Alert.alert(
          "Unable to Load Navigation",
          error?.message || "Could not connect to the server.",
          [{ text: "Go Back", onPress: () => router.back() }]
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [deliveryId, router, applySyncedDelivery]);

  // Live 5-second + on-focus sync so Dispatch Return-to-HQ (No-Show) reroutes immediately
  useFocusEffect(
    useCallback(() => {
      if (!deliveryId) return undefined;
      let active = true;

      const pollStatus = () => {
        if (
          !active ||
          !initialLoadedRef.current ||
          navigationStateRef.current === "completed" ||
          cancelledHandledRef.current
        ) {
          return;
        }
        getDelivery(deliveryId)
          .then((data) => {
            if (!active) return;
            applySyncedDelivery(data, { isInitial: false });
          })
          .catch(() => {});
      };

      pollStatus();
      const interval = setInterval(pollStatus, 5000);

      return () => {
        active = false;
        clearInterval(interval);
      };
    }, [deliveryId, applySyncedDelivery])
  );

  const delivery = useMemo(() => {
    if (!backendDelivery) return null;

    const request = backendDelivery.request || {};
    const vehicle = backendDelivery.vehicle || {};
    const customer = request.customer || {};
    const assignedDriver = backendDelivery.driver?.user || {};
    const preTrip = backendDelivery.checklists?.find(
      (entry) => entry.type === "pre_trip"
    );
    const totalPrice = Number(request.total_price || 0);
    const paidAmount = Number(backendDelivery.trip_cost || 0);
    const distance = Number(request.distance_km || 0);

    return {
      ...backendDelivery,
      id: backendDelivery.delivery_id,
      delivery_id: backendDelivery.delivery_id,
      requestId: `RQ${String(request.request_id || "").padStart(5, "0")}`,
      tripTicketNo: `TT-${String(backendDelivery.delivery_id).padStart(6, "0")}`,
      date: backendDelivery.trip_date
        ? new Date(`${backendDelivery.trip_date}T00:00:00`).toLocaleDateString()
        : backendDelivery.created_at
          ? new Date(backendDelivery.created_at).toLocaleDateString()
          : "",
      driver: assignedDriver.full_name || "",
      customerName:
        customer.full_name ||
        customer.name ||
        request.receiver_name ||
        "Customer",
      customerPhone: customer.phone || request.receiver_phone || "",
      contact: customer.phone || request.receiver_phone || "",
      balance: formatMoney(Math.max(totalPrice - paidAmount, 0)),
      cargo: request.cargo_type || "",
      cargoDescription: request.cargo_type || "",
      clientName: customer.full_name || customer.name || request.receiver_name || "",
      receiverName: request.receiver_name || null,
      receiverPhone: request.receiver_phone || null,
      driverNotes: request.driver_notes || null,
      locationPhotoUrl: request.location_photo_url || null,
      weight: request.weight ? `${request.weight}kg` : "",
      pickup:
        backendDelivery.is_relief && backendDelivery.cargo_loaded && backendDelivery.relief_origin_address
          ? backendDelivery.relief_origin_address
          : request.pickup_address || "",
      dropoff: request.dropoff_address || "",
      distance: routeMetrics?.distanceFormatted
        ? routeMetrics.distanceFormatted
        : routeMetrics?.distanceKm != null
          ? `${routeMetrics.distanceKm} km`
          : navigationState === "in_transit_dropoff"
            ? (distance ? `${distance} km` : "—")
            : "Calculating...",
      eta: routeMetrics?.etaFormatted
        ? routeMetrics.etaFormatted
        : routeMetrics?.durationMins != null
          ? `${routeMetrics.durationMins} mins`
          : navigationState === "in_transit_dropoff"
            ? (distance ? `${Math.max(Math.round((distance / 40) * 60), 1)} mins` : "—")
            : "Calculating...",
      startingOdometer:
        backendDelivery.starting_odometer ??
        preTrip?.starting_odometer ??
        vehicle.odometer_reading ??
        null,
      startingFuel:
        backendDelivery.starting_fuel ??
        preTrip?.starting_fuel ??
        backendDelivery.fuel_issued ??
        vehicle.fuel_level ??
        null,
      fuelIssued:
        backendDelivery.fuel_issued !== null && backendDelivery.fuel_issued !== undefined && backendDelivery.fuel_issued !== ""
          ? Number(backendDelivery.fuel_issued)
          : "",
      fuelAllowance:
        backendDelivery.fuel_allowance !== null && backendDelivery.fuel_allowance !== undefined && backendDelivery.fuel_allowance !== ""
          ? Number(backendDelivery.fuel_allowance)
          : 0,
      fuelReceiptNo: backendDelivery.fuel_receipt_no || "",
      vehicle: [vehicle.brand, vehicle.model, vehicle.plate_number]
        .filter(Boolean)
        .join(" • "),
      fragility: request.fragility || "",
      remarks: backendDelivery.remarks || "N/A",
    };
  }, [backendDelivery, routeMetrics, navigationState]);

  useEffect(() => {
    if (navigationState !== "completed") return;

    clearActiveAcceptedDeliveryId().catch(() => {});
    setShowCompleted(true);

    const timer = setTimeout(() => {
      setShowCompleted(false);
      router.replace({
        pathname: "/(tabs)/home",
        params: { completed: "1" },
      });
    }, 1500);

    return () => clearTimeout(timer);
  }, [navigationState]);

  const handleStatusChange = async (status) => {
    const updated = await updateDriverDeliveryStatus(deliveryId, status);
    setBackendDelivery(updated);
  };

  const handleConfirmHqArrival = useCallback(async () => {
    if (hqArrivalTriggeredRef.current) return;
    hqArrivalTriggeredRef.current = true;
    try {
      const res = await markDeliveryArrivedAtHq(deliveryId);
      const updated = res?.delivery || res;
      if (updated) {
        setBackendDelivery(updated);
      }
      setNavigationState("completed");
    } catch (error) {
      hqArrivalTriggeredRef.current = false;
      throw error;
    }
  }, [deliveryId]);

  const handleConfirmHqArrivalRef = useRef(handleConfirmHqArrival);
  handleConfirmHqArrivalRef.current = handleConfirmHqArrival;

  useEffect(() => {
    if (navigationState === "returning_to_hq" && isNearHq && !hqArrivalTriggeredRef.current) {
      handleConfirmHqArrival().catch(() => {});
    }
  }, [navigationState, isNearHq, handleConfirmHqArrival]);

  const lastSyncTimeRef = useRef(0);
  const handleLocationChange = useCallback(
    (coordinate) => {
      if (coordinate?.latitude != null && coordinate?.longitude != null) {
        const distKm = haversineDistanceKm(coordinate, DEFAULT_HQ_COORDINATES);
        const meters = Math.round(distKm * 1000);
        setHqDistanceMeters(meters);
        const near = meters <= 150;
        setIsNearHq(near);
        if (near && navigationStateRef.current === "returning_to_hq" && !hqArrivalTriggeredRef.current) {
          handleConfirmHqArrivalRef.current?.().catch(() => {});
        }
      }

      const now = Date.now();
      // Steady 2.2-second rhythm avoids network congestion over Ngrok
      if (now - lastSyncTimeRef.current < 2200) {
        return;
      }
      lastSyncTimeRef.current = now;

      updateDeliveryLocation(
        deliveryId,
        coordinate.latitude,
        coordinate.longitude
      ).catch((error) => {
        console.log("LOCATION SYNC ERROR:", error);
      });
    },
    [deliveryId]
  );

  if (loading || !delivery) {
    return (
      <SafeAreaView style={styles.container} edges={["top"]}>
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color="#B91F27" />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={["top", "bottom"]}>
      <View style={styles.container}>
        <NavigationHeader
          navigationState={navigationState}
          deliveryId={deliveryId}
        />

        <View style={styles.mapContainer}>
          {!isPodOpen && (
            <NavigationMap
              delivery={backendDelivery}
              navigationState={navigationState}
              onLocationChange={handleLocationChange}
              onHazardAlert={setActiveHazardAlert}
              onRouteMetrics={setRouteMetrics}
            />
          )}

          <NavigationRoutePreview
            delivery={delivery}
            navigationState={navigationState}
            isNearHq={isNearHq}
            hqDistanceMeters={hqDistanceMeters}
          />

          <WeatherRouteAdvisory
            delivery={backendDelivery}
            navigationState={navigationState}
          />

          {activeHazardAlert && (
            <View style={styles.hazardBanner}>
              <View style={styles.hazardHeader}>
                <Ionicons name="warning" size={16} color="#EF4444" />
                <Text style={styles.hazardTitle}>
                  HAZARD AHEAD ({activeHazardAlert.distanceKm} km)
                </Text>
                <TouchableOpacity
                  onPress={() => setActiveHazardAlert(null)}
                  style={styles.hazardClose}
                >
                  <Ionicons name="close" size={16} color="#9CA3AF" />
                </TouchableOpacity>
              </View>
              <Text style={styles.hazardName} numberOfLines={1}>
                {activeHazardAlert.name}
              </Text>
              <Text style={styles.hazardAdvisory} numberOfLines={2}>
                {activeHazardAlert.advisory}
              </Text>
            </View>
          )}
        </View>

        <NavigationInfoSheet
          delivery={delivery}
          navigationState={navigationState}
          setNavigationState={setNavigationState}
          onStatusChange={handleStatusChange}
          onDeliveryUpdated={setBackendDelivery}
          onPodVisibilityChange={setIsPodOpen}
          onConfirmHqArrival={handleConfirmHqArrival}
          isNearHq={isNearHq}
          hqDistanceMeters={hqDistanceMeters}
        />

        {showCompleted && (
          <View style={styles.completedMessage}>
            <Text style={styles.completedTitle}>Delivery Completed!</Text>
            <Text style={styles.completedText}>
              Returning to Home...
            </Text>
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#DDE0EE",
  },

  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },

  mapContainer: {
    flex: 1,
  },

  hazardBanner: {
    position: "absolute",
    top: 138,
    left: 14,
    right: 14,
    backgroundColor: "#1F2937",
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderLeftWidth: 4,
    borderLeftColor: "#EF4444",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 10,
    zIndex: 28,
  },

  hazardHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 3,
  },

  hazardTitle: {
    color: "#EF4444",
    fontSize: 11,
    fontWeight: "800",
    marginLeft: 6,
    flex: 1,
    letterSpacing: 0.5,
  },

  hazardClose: {
    padding: 2,
  },

  hazardName: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 2,
  },

  hazardAdvisory: {
    color: "#D1D5DB",
    fontSize: 11,
    lineHeight: 15,
  },

  completedMessage: {
    position: "absolute",
    top: 162,
    left: 44,
    right: 44,
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#BBF7D0",
    paddingVertical: 16,
    paddingHorizontal: 20,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 18,
    zIndex: 40,
  },

  completedTitle: {
    color: "#3D9B58",
    fontSize: 15,
    fontWeight: "900",
    textAlign: "center",
  },

  completedText: {
    color: "#777987",
    fontSize: 12,
    marginTop: 4,
    textAlign: "center",
  },
});

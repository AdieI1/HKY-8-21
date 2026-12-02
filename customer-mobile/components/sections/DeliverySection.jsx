import { useEffect, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { Alert, Dimensions, Image, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { getFleetAvailabilityForecast } from "../../services/api";
import { useTheme } from "../../context/ThemeContext";

const { width, height } = Dimensions.get("window");

export default function DeliverySection({
  pickup,
  dropoff,
  onOpenMap,
  schedule,
  onScheduleChange,
  receiverName,
  receiverPhone,
  onReceiverChange,
  driverNotes,
  locationPhoto,
  onDriverNotesChange,
  onLocationPhotoChange,
}) {
  const { isDark, colors } = useTheme();
  const [forecast, setForecast] = useState(null);

  const pickLocationPhoto = async (source) => {
    try {
      const options = {
        mediaTypes: ["images"],
        allowsEditing: false,
        quality: 1,
        base64: false,
        exif: false,
      };
      let result;
      if (source === "camera") {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert("Camera Permission Needed", "Please allow camera access to take a location photo.");
          return;
        }
        result = await ImagePicker.launchCameraAsync(options);
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert("Gallery Permission Needed", "Please allow photo library access to choose a location photo.");
          return;
        }
        result = await ImagePicker.launchImageLibraryAsync(options);
      }

      if (!result.canceled && result.assets?.[0]?.uri) {
        const asset = result.assets[0];
        onLocationPhotoChange?.({
          uri: asset.uri,
          fileName: asset.fileName || `location-${Date.now()}.jpg`,
          mimeType: asset.mimeType || "image/jpeg",
        });
      }
    } catch (err) {
      Alert.alert("Photo Error", err?.message || "Could not select location photo.");
    }
  };

  useEffect(() => {
    getFleetAvailabilityForecast()
      .then((data) => setForecast(data))
      .catch(() => {});
  }, []);

  const handleOpenMap = (type) => {
    if (onOpenMap) onOpenMap(type);
  };

  const isScheduled = !!schedule?.isScheduled;

  const getTodayDate = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const getFutureDate = (daysAhead) => {
    const d = new Date();
    d.setDate(d.getDate() + daysAhead);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const getFutureLabel = (daysAhead) => {
    const d = new Date();
    d.setDate(d.getDate() + daysAhead);
    return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  };

  const blockedDates = forecast?.blocked_dates || [];
  const earliestDate = forecast?.earliest_available_date;
  const earliestLabel = forecast?.earliest_available_label;

  const dateOptions = [1, 2, 3, 4].map((dAhead) => {
    const val = getFutureDate(dAhead);
    const isBlocked = blockedDates.includes(val);
    const baseLabel = dAhead === 1 ? `Tomorrow (${getFutureLabel(1)})` : getFutureLabel(dAhead);
    return {
      label: isBlocked ? `${baseLabel} (Full)` : baseLabel,
      value: val,
      isBlocked,
    };
  });

  const properTimes = [
    "08:00 AM",
    "09:00 AM",
    "10:00 AM",
    "11:00 AM",
    "01:00 PM",
    "02:00 PM",
    "03:00 PM",
    "04:00 PM",
    "05:00 PM",
  ];

  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.cardBorder, borderWidth: isDark ? 1 : 0 }]}>

      <Text style={styles.title}>Delivery Location</Text> 
      <View style={[styles.divider, { backgroundColor: colors.divider }]} />

      <Text style={[styles.label, { color: colors.textMuted }]}>Select Pick-up address</Text>
      <TouchableOpacity
        style={[styles.input, { backgroundColor: colors.inputBg, borderColor: colors.inputBorder, borderWidth: isDark ? 1 : 0 }]}
        onPress={() => handleOpenMap("pickup")}
      >
        <View style={styles.row}>
          <Ionicons name="location-sharp" size={18} color="#E53935" />
          <Text style={[styles.text, { color: pickup?.address ? colors.text : colors.textSubtle }]}>
            {pickup?.address ? pickup.address : "Tap to select pickup location"}
          </Text>
        </View>
      </TouchableOpacity>

      <Text style={[styles.label, { color: colors.textMuted }]}>Set Drop-off address</Text>
      <TouchableOpacity
        style={[styles.input, { backgroundColor: colors.inputBg, borderColor: colors.inputBorder, borderWidth: isDark ? 1 : 0 }]}
        onPress={() => handleOpenMap("dropoff")}
      >
        <View style={styles.row}>
          <Ionicons name="location-sharp" size={18} color="#E53935" />
          <Text style={[styles.text, { color: dropoff?.address ? colors.text : colors.textSubtle }]}>
            {dropoff?.address ? dropoff.address : "Tap to select drop-off location"}
          </Text>
        </View>
      </TouchableOpacity>

      {/* Receiver / Contact Person */}
      <Text style={[styles.label, { color: colors.textMuted, marginTop: 4 }]}>
        Contact Person for Receiving Delivery (Receiver)
      </Text>
      <View style={[styles.input, { backgroundColor: colors.inputBg, borderColor: colors.inputBorder, borderWidth: isDark ? 1 : 0, paddingVertical: 8 }]}>
        <View style={styles.row}>
          <Ionicons name="person-outline" size={18} color="#E53935" />
          <TextInput
            style={[styles.text, { color: colors.text }]}
            placeholder="Receiver Full Name (e.g. Juan Dela Cruz)"
            placeholderTextColor={colors.textSubtle}
            value={receiverName || ""}
            onChangeText={(val) => onReceiverChange?.("receiverName", val)}
          />
        </View>
      </View>

      <Text style={[styles.label, { color: colors.textMuted }]}>
        Receiver Contact Phone Number
      </Text>
      <View style={[styles.input, { backgroundColor: colors.inputBg, borderColor: colors.inputBorder, borderWidth: isDark ? 1 : 0, paddingVertical: 8 }]}>
        <View style={styles.row}>
          <Ionicons name="call-outline" size={18} color="#E53935" />
          <TextInput
            style={[styles.text, { color: colors.text }]}
            placeholder="Receiver Phone (09...)"
            placeholderTextColor={colors.textSubtle}
            keyboardType="phone-pad"
            maxLength={11}
            value={receiverPhone || ""}
            onChangeText={(val) => {
              const cleaned = val.replace(/[^0-9]/g, "").slice(0, 11);
              onReceiverChange?.("receiverPhone", cleaned);
            }}
          />
        </View>
      </View>

      {/* Delivery Timing / Scheduling */}
      <Text style={[styles.title, { marginTop: 8 }]}>Delivery Timing</Text>
      <View style={[styles.divider, { backgroundColor: colors.divider }]} />

      {!isScheduled && (forecast?.available_drivers_now === 0 || blockedDates.includes(getTodayDate())) && (() => {
        const isAllOffDuty =
          forecast?.availability_reason === "all_off_duty" &&
          !blockedDates.includes(getTodayDate());

        if (isAllOffDuty) {
          return (
            <View
              style={[
                styles.demandAlert,
                {
                  backgroundColor: isDark ? "#0F172A" : "#EFF6FF",
                  borderColor: isDark ? "#1E3A8A" : "#BFDBFE",
                },
              ]}
            >
              <Ionicons
                name="time-outline"
                size={16}
                color={isDark ? "#60A5FA" : "#1D4ED8"}
              />
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    styles.demandAlertTitle,
                    { color: isDark ? "#93C5FD" : "#1E3A8A" },
                  ]}
                >
                  Drivers Currently Off Duty
                </Text>
                <Text
                  style={[
                    styles.demandAlertText,
                    { color: isDark ? "#DBEAFE" : "#1E40AF" },
                  ]}
                >
                  All drivers are currently off duty. Please wait for the next
                  driver to go on duty, or schedule for{" "}
                  <Text style={{ fontWeight: "700" }}>
                    {earliestLabel || "a future date"}
                  </Text>{" "}
                  to lock in a confirmed slot.
                </Text>
              </View>
            </View>
          );
        }

        return (
          <View
            style={[
              styles.demandAlert,
              {
                backgroundColor: isDark ? "#451A03" : "#FEF3C7",
                borderColor: isDark ? "#78350F" : "#FDE68A",
              },
            ]}
          >
            <Ionicons
              name="warning-outline"
              size={16}
              color={isDark ? "#FBBF24" : "#B45309"}
            />
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.demandAlertTitle,
                  { color: isDark ? "#FBBF24" : "#92400E" },
                ]}
              >
                High Fleet Demand Today
              </Text>
              <Text
                style={[
                  styles.demandAlertText,
                  { color: isDark ? "#FDE68A" : "#78350F" },
                ]}
              >
                All fleet drivers are currently on delivery trips. Scheduling for{" "}
                <Text style={{ fontWeight: "700" }}>
                  {earliestLabel || "a future date"}
                </Text>{" "}
                locks in a confirmed slot.
              </Text>
            </View>
          </View>
        );
      })()}

      <View style={styles.toggleRow}>
        <TouchableOpacity
          style={[styles.toggleBtn, { backgroundColor: isDark ? colors.inputBg : "#F1F2F4", borderColor: colors.cardBorder }, !isScheduled && styles.toggleBtnActive]}
          onPress={() => onScheduleChange?.({ isScheduled: false, date: "", timeSlot: "" })}
        >
          <Ionicons name="flash-outline" size={16} color={!isScheduled ? "#fff" : colors.textMuted} />
          <Text style={[styles.toggleBtnText, { color: !isScheduled ? "#fff" : colors.textMuted }, !isScheduled && styles.toggleBtnTextActive]}>
            Deliver Now
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.toggleBtn, { backgroundColor: isDark ? colors.inputBg : "#F1F2F4", borderColor: colors.cardBorder }, isScheduled && styles.toggleBtnActive]}
          onPress={() => onScheduleChange?.({
            isScheduled: true,
            date: schedule?.date || earliestDate || getFutureDate(1),
            timeSlot: schedule?.timeSlot || "09:00 AM",
          })}
        >
          <Ionicons name="calendar-outline" size={16} color={isScheduled ? "#fff" : colors.textMuted} />
          <Text style={[styles.toggleBtnText, { color: isScheduled ? "#fff" : colors.textMuted }, isScheduled && styles.toggleBtnTextActive]}>
            Schedule for Later
          </Text>
        </TouchableOpacity>
      </View>

      {isScheduled && (
        <View style={[styles.scheduleBox, { backgroundColor: isDark ? colors.inputBg : "#FAFAFA", borderColor: colors.cardBorder }]}>
          <Text style={[styles.scheduleLabel, { color: colors.text }]}>Select Date</Text>
          <View style={styles.slotGrid}>
            {dateOptions.map((opt) => {
              const selected = schedule?.date === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value}
                  style={[
                    styles.slotChip,
                    { backgroundColor: isDark ? colors.card : "#F1F2F4", borderColor: colors.cardBorder },
                    selected && styles.slotChipActive,
                    opt.isBlocked && styles.slotChipBlocked,
                  ]}
                  onPress={() => {
                    if (opt.isBlocked) {
                      Alert.alert(
                        "Date Fully Booked",
                        `All drivers are currently on long-haul routes on this date. Please select ${earliestLabel || "an available date"}.`
                      );
                      return;
                    }
                    onScheduleChange?.({ ...schedule, date: opt.value });
                  }}
                >
                  <Text
                    style={[
                      styles.slotChipText,
                      { color: colors.text },
                      selected && styles.slotChipTextActive,
                      opt.isBlocked && styles.slotChipTextBlocked,
                    ]}
                  >
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={[styles.scheduleLabel, { marginTop: 10, color: colors.text }]}>Preferred Delivery Time</Text>
          <View style={styles.timeGrid}>
            {properTimes.map((time) => {
              const selected = (schedule?.timeSlot || "09:00 AM") === time;
              return (
                <TouchableOpacity
                  key={time}
                  style={[
                    styles.timeChip,
                    { backgroundColor: isDark ? colors.card : "#F1F2F4", borderColor: colors.cardBorder },
                    selected && styles.timeChipActive,
                  ]}
                  onPress={() => onScheduleChange?.({ ...schedule, timeSlot: time })}
                >
                  <Ionicons
                    name={selected ? "time" : "time-outline"}
                    size={12}
                    color={selected ? "#E53935" : colors.textMuted}
                  />
                  <Text style={[styles.timeChipText, { color: colors.text }, selected && styles.timeChipTextActive]}>
                    {time}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <View style={[styles.customTimeRow, { backgroundColor: isDark ? colors.card : "#F1F2F4", borderColor: colors.cardBorder }]}>
            <Ionicons name="create-outline" size={15} color={colors.textMuted} />
            <TextInput
              style={[styles.customTimeInput, { color: colors.text }]}
              placeholder="Or enter custom time (e.g. 10:30 AM)"
              placeholderTextColor={colors.textSubtle}
              value={schedule?.timeSlot || ""}
              onChangeText={(text) => onScheduleChange?.({ ...schedule, timeSlot: text })}
            />
          </View>
        </View>
      )}

      {/* Driver Notes & Location Photo (Optional) */}
      <Text style={[styles.title, { marginTop: 12 }]}>Driver Notes &amp; Location Photo</Text>
      <View style={[styles.divider, { backgroundColor: colors.divider }]} />

      <Text style={[styles.label, { color: colors.textMuted }]}>
        Notes for Driver (Optional — landmarks, gate color, access tips)
      </Text>
      <View
        style={[
          styles.input,
          {
            backgroundColor: colors.inputBg,
            borderColor: colors.inputBorder,
            borderWidth: isDark ? 1 : 0,
            paddingVertical: 10,
          },
        ]}
      >
        <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
          <Ionicons name="document-text-outline" size={18} color="#E53935" style={{ marginTop: 2 }} />
          <TextInput
            style={[styles.text, { color: colors.text, minHeight: 58, textAlignVertical: "top" }]}
            placeholder="e.g. Blue warehouse gate beside Petron, ring guard bell #2, enter from North Ave..."
            placeholderTextColor={colors.textSubtle}
            multiline
            maxLength={500}
            value={driverNotes || ""}
            onChangeText={(val) => onDriverNotesChange?.(val)}
          />
        </View>
      </View>

      <Text style={[styles.label, { color: colors.textMuted }]}>
        Location / Landmark Photo (Optional)
      </Text>
      {locationPhoto?.uri ? (
        <View
          style={{
            borderRadius: 10,
            overflow: "hidden",
            borderWidth: 1,
            borderColor: colors.cardBorder || "#E5E7EB",
            backgroundColor: colors.inputBg,
            marginBottom: 8,
          }}
        >
          <Image
            source={{ uri: locationPhoto.uri }}
            style={{ width: "100%", height: 150, resizeMode: "cover" }}
          />
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 10,
              paddingVertical: 8,
            }}
          >
            <Text style={{ fontSize: 12, color: colors.textMuted, flex: 1 }} numberOfLines={1}>
              Location photo attached
            </Text>
            <TouchableOpacity
              onPress={() => onLocationPhotoChange?.(null)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 6,
                backgroundColor: "#FEE2E2",
              }}
            >
              <Ionicons name="trash-outline" size={14} color="#DC2626" />
              <Text style={{ fontSize: 12, fontWeight: "700", color: "#DC2626" }}>Remove</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <View style={styles.toggleRow}>
          <TouchableOpacity
            style={[styles.toggleBtn, { backgroundColor: colors.inputBg, borderColor: colors.cardBorder }]}
            onPress={() => pickLocationPhoto("camera")}
          >
            <Ionicons name="camera-outline" size={16} color="#E53935" />
            <Text style={[styles.toggleBtnText, { color: colors.text }]}>Take Photo</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.toggleBtn, { backgroundColor: colors.inputBg, borderColor: colors.cardBorder }]}
            onPress={() => pickLocationPhoto("gallery")}
          >
            <Ionicons name="image-outline" size={16} color="#E53935" />
            <Text style={[styles.toggleBtnText, { color: colors.text }]}>Choose Photo</Text>
          </TouchableOpacity>
        </View>
      )}

    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#fff",
    padding: width * 0.04,
    borderRadius: width * 0.04,
    marginBottom: height * 0.015,
  },

  title: {
    fontSize: width * 0.04,
    fontWeight: "700",
    color: "#E53935",
    marginBottom: height * 0.01,
  },

  divider: {
    height: 1,
    backgroundColor: "#eee",
    marginBottom: height * 0.01,
  },

  label: {
    fontSize: width * 0.032,
    color: "#777",
    marginBottom: 4,
  },

  input: {
    backgroundColor: "#F1F2F4",
    paddingVertical: height * 0.015,
    paddingHorizontal: width * 0.03,
    borderRadius: width * 0.03,
    marginBottom: height * 0.012,
  },

  row: {
    flexDirection: "row",
    alignItems: "center",
  },

  text: {
    fontSize: width * 0.035,
    color: "#777",
    marginLeft: 8,
    flex: 1,
  },

  toggleRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 10,
  },

  toggleBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: height * 0.012,
    backgroundColor: "#F1F2F4",
    borderRadius: width * 0.025,
    borderWidth: 1,
    borderColor: "#E5E7EB",
  },

  toggleBtnActive: {
    backgroundColor: "#E53935",
    borderColor: "#E53935",
  },

  toggleBtnText: {
    fontSize: width * 0.032,
    fontWeight: "600",
    color: "#555",
  },

  toggleBtnTextActive: {
    color: "#fff",
  },

  scheduleBox: {
    backgroundColor: "#FAFAFA",
    padding: width * 0.03,
    borderRadius: width * 0.025,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    marginTop: 4,
  },

  scheduleLabel: {
    fontSize: width * 0.03,
    fontWeight: "600",
    color: "#666",
    marginBottom: 6,
  },

  slotGrid: {
    flexDirection: "column",
    gap: 6,
  },

  slotChip: {
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#D1D5DB",
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 6,
  },

  slotChipActive: {
    borderColor: "#E53935",
    backgroundColor: "#FFF5F5",
  },

  slotChipText: {
    fontSize: width * 0.03,
    color: "#444",
  },

  slotChipTextActive: {
    color: "#E53935",
    fontWeight: "600",
  },

  timeGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginBottom: 8,
  },

  timeChip: {
    width: "31.5%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#D1D5DB",
    paddingVertical: 7,
    borderRadius: 6,
  },

  timeChipActive: {
    borderColor: "#E53935",
    backgroundColor: "#FFF5F5",
  },

  timeChipText: {
    fontSize: width * 0.027,
    color: "#444",
  },

  timeChipTextActive: {
    color: "#E53935",
    fontWeight: "700",
  },

  customTimeRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#D1D5DB",
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 6,
  },

  customTimeInput: {
    flex: 1,
    fontSize: width * 0.03,
    color: "#222",
    padding: 0,
  },

  demandAlert: {
    flexDirection: "row",
    alignItems: "flex-start",
    backgroundColor: "#FFFBEB",
    borderWidth: 1,
    borderColor: "#FDE68A",
    borderRadius: 8,
    padding: 10,
    gap: 8,
    marginBottom: 8,
  },

  demandAlertTitle: {
    fontSize: width * 0.03,
    fontWeight: "700",
    color: "#92400E",
    marginBottom: 2,
  },

  demandAlertText: {
    fontSize: width * 0.026,
    color: "#78350F",
    lineHeight: 16,
  },

  slotChipBlocked: {
    backgroundColor: "#F3F4F6",
    borderColor: "#E5E7EB",
    opacity: 0.65,
  },

  slotChipTextBlocked: {
    color: "#9CA3AF",
    textDecorationLine: "line-through",
  },
});
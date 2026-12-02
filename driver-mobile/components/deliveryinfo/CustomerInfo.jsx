import React, { useState } from "react";
import {
    StyleSheet,
    View,
    Text,
    Image,
    TouchableOpacity,
    Modal,
} from "react-native";

import Ionicons from "@expo/vector-icons/Ionicons";
import { resolveStorageUrl } from "../../utils/imageUrl";

const NGROK_IMAGE_HEADERS = {
    "ngrok-skip-browser-warning": "true",
};

export default function CustomerInfo({ delivery }) {
    const [photoModalVisible, setPhotoModalVisible] = useState(false);
    const request = delivery?.request;
    const customer = request?.customer;
    const driverNotes = request?.driver_notes || null;
    const locationPhotoUrl = resolveStorageUrl(
        request?.location_photo_url || request?.location_photo_path
    );

    // Request ID from backend
    const requestId =
        request?.request_id ||
        request?.request_number ||
        request?.reference_number ||
        "Not provided";

    // Customer name from backend
    const customerName =
        customer?.full_name ||
        customer?.name ||
        customer?.customer_name ||
        "Customer";

    // Customer contact number from backend
    const contactNumber =
        customer?.phone_number ||
        customer?.contact_number ||
        customer?.phone ||
        customer?.mobile_number ||
        "Not provided";

    // Payment information
    const paymentTerm = request?.payment_term;

    const totalPrice =
        request?.total_price !== null &&
        request?.total_price !== undefined
            ? Number(request.total_price)
            : 0;

    const tripCost =
        delivery?.trip_cost !== null &&
        delivery?.trip_cost !== undefined
            ? Number(delivery.trip_cost)
            : 0;

    // Calculate remaining balance for downpayment
    let remainingBalance = 0;

    if (paymentTerm === "downpayment") {
        remainingBalance = Math.max(
            totalPrice - tripCost,
            0
        );
    }

    const formattedBalance =
        remainingBalance > 0
            ? `₱${remainingBalance.toLocaleString(
                  "en-PH",
                  {
                      minimumFractionDigits: 0,
                      maximumFractionDigits: 2,
                  }
              )}`
            : "₱0";

    return (
        <View style={styles.card}>

            {/* Request ID */}
            <View style={styles.requestRow}>
                <Ionicons
                    name="reader-outline"
                    size={17}
                    color="#F24848"
                />

                <Text style={styles.requestText}>
                    Request ID: {requestId}
                </Text>
            </View>

            {/* Receiving Contact Person */}
            {request?.receiver_name ? (
                <View style={styles.receiverBox}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                        <Ionicons name="person-circle-outline" size={17} color="#DE2226" />
                        <Text style={styles.receiverLabel}>RECEIVING CONTACT PERSON:</Text>
                    </View>
                    <Text style={styles.receiverNameText}>{request.receiver_name}</Text>
                    {request.receiver_phone ? (
                        <Text style={styles.receiverPhoneText}>
                            <Text style={styles.bold}>Phone:</Text> {request.receiver_phone}
                        </Text>
                    ) : null}
                </View>
            ) : null}

            {/* Customer name */}
            <Text style={[styles.customerName, request?.receiver_name ? { fontSize: 13, color: "#6B7280", marginTop: 6 } : null]}>
                {request?.receiver_name ? `Booked by Customer: ${customerName}` : customerName}
            </Text>

            {/* Contact number */}
            <Text style={styles.contact}>
                <Text style={styles.bold}>
                    {request?.receiver_name ? "Customer Phone:" : "Contact Number:"}
                </Text>{" "}
                {contactNumber}
            </Text>

            <View style={styles.divider} />

            {/* Remaining balance */}
            {paymentTerm === "downpayment" && (
                <View style={styles.balanceRow}>
                    <Ionicons
                        name="warning-outline"
                        size={18}
                        color="#F24848"
                    />

                    <Text style={styles.balanceText}>
                        Collect remaining balance:{" "}
                        <Text style={styles.balance}>
                            {formattedBalance}
                        </Text>
                    </Text>
                </View>
            )}

            {/* Customer Notes for Driver & Location Photo */}
            {(driverNotes || locationPhotoUrl) ? (
                <View style={styles.notesBox}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4 }}>
                        <Ionicons name="document-text-outline" size={16} color="#B45309" />
                        <Text style={styles.notesLabel}>CUSTOMER NOTES FOR DRIVER</Text>
                    </View>
                    {driverNotes ? (
                        <Text style={styles.notesText}>{driverNotes}</Text>
                    ) : null}
                    {locationPhotoUrl ? (
                        <TouchableOpacity
                            activeOpacity={0.85}
                            onPress={() => setPhotoModalVisible(true)}
                            style={styles.photoThumbWrap}
                        >
                            <Image
                                source={{ uri: locationPhotoUrl, headers: NGROK_IMAGE_HEADERS }}
                                style={styles.photoThumb}
                            />
                            <View style={styles.photoCaptionRow}>
                                <Ionicons name="expand-outline" size={13} color="#1D4ED8" />
                                <Text style={styles.photoCaptionText}>Tap to enlarge location photo</Text>
                            </View>
                        </TouchableOpacity>
                    ) : null}
                </View>
            ) : null}

            {locationPhotoUrl ? (
                <Modal
                    visible={photoModalVisible}
                    transparent
                    animationType="fade"
                    onRequestClose={() => setPhotoModalVisible(false)}
                >
                    <View style={styles.photoModalOverlay}>
                        <TouchableOpacity
                            style={styles.photoModalClose}
                            onPress={() => setPhotoModalVisible(false)}
                        >
                            <Ionicons name="close" size={26} color="#FFFFFF" />
                        </TouchableOpacity>
                        <Image
                            source={{ uri: locationPhotoUrl, headers: NGROK_IMAGE_HEADERS }}
                            style={styles.photoModalImage}
                            resizeMode="contain"
                        />
                    </View>
                </Modal>
            ) : null}

        </View>
    );
}

const styles = StyleSheet.create({
    card: {
        backgroundColor: "#F4F5FC",
        borderRadius: 12,
        padding: 12,
        marginBottom: 16,
    },

    requestRow: {
        flexDirection: "row",
        alignItems: "center",
    },

    requestText: {
        fontSize: 14,
        color: "#30313A",
        marginLeft: 5,
    },

    receiverBox: {
        backgroundColor: "#FFFFFF",
        borderRadius: 8,
        borderWidth: 1,
        borderColor: "#FCA5A5",
        padding: 10,
        marginTop: 8,
        marginBottom: 4,
    },

    receiverLabel: {
        fontSize: 11,
        fontWeight: "800",
        color: "#DC2626",
        letterSpacing: 0.5,
    },

    receiverNameText: {
        fontSize: 18,
        fontWeight: "800",
        color: "#1E293B",
        marginTop: 2,
    },

    receiverPhoneText: {
        fontSize: 13,
        color: "#475569",
        marginTop: 3,
    },

    customerName: {
        fontSize: 22,
        fontWeight: "700",
        color: "#282932",
        marginTop: 4,
    },

    contact: {
        fontSize: 13,
        color: "#4C4D55",
        marginTop: 5,
    },

    bold: {
        fontWeight: "700",
        color: "#292A32",
    },

    divider: {
        height: 1,
        backgroundColor: "#C8C9D0",
        marginVertical: 8,
    },

    balanceRow: {
        flexDirection: "row",
        alignItems: "center",
    },

    balanceText: {
        flex: 1,
        fontSize: 14,
        fontWeight: "600",
        color: "#292A32",
        marginLeft: 6,
    },

    balance: {
        color: "#3E8C22",
        fontWeight: "700",
    },

    notesBox: {
        marginTop: 10,
        backgroundColor: "#FFFBEB",
        borderWidth: 1,
        borderColor: "#FCD34D",
        borderRadius: 10,
        padding: 10,
    },

    notesLabel: {
        fontSize: 11,
        fontWeight: "800",
        color: "#B45309",
        letterSpacing: 0.4,
    },

    notesText: {
        fontSize: 13,
        color: "#451A03",
        lineHeight: 19,
    },

    photoThumbWrap: {
        marginTop: 8,
        borderRadius: 8,
        overflow: "hidden",
        borderWidth: 1,
        borderColor: "#FDE68A",
        backgroundColor: "#FFFFFF",
    },

    photoThumb: {
        width: "100%",
        height: 135,
        resizeMode: "cover",
    },

    photoCaptionRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        paddingVertical: 6,
        backgroundColor: "#EFF6FF",
    },

    photoCaptionText: {
        fontSize: 12,
        fontWeight: "700",
        color: "#1D4ED8",
    },

    photoModalOverlay: {
        flex: 1,
        backgroundColor: "rgba(0,0,0,0.9)",
        justifyContent: "center",
        alignItems: "center",
        padding: 16,
    },

    photoModalClose: {
        position: "absolute",
        top: 46,
        right: 20,
        zIndex: 10,
        backgroundColor: "rgba(255,255,255,0.18)",
        borderRadius: 20,
        padding: 8,
    },

    photoModalImage: {
        width: "100%",
        height: "75%",
    },
});

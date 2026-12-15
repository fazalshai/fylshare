import React, { useState, useEffect, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useDropzone } from "react-dropzone";
import {
  Upload,
  Copy,
  Check,
  QrCode,
  ArrowRight,
  X,
  FileText,
  RefreshCw,
  ShieldAlert,
  Clock,
  Info,
} from "lucide-react";
import Toast from "./Toast";
import config from "./config";
import { trackEvent, getSizeBucket } from "./analytics";
import { activityHeaders, newEventId, setParticipantToken } from "./rewardsClient";

// Record failed/cancelled upload attempts (idempotent by eventId). Never blocks the user.
function reportUploadTelemetry(eventId, status) {
  try {
    fetch(`${config.API_BASE_URL}/api/uploads/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...activityHeaders() },
      body: JSON.stringify({ eventId, status }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // ignore
  }
}

const MAX_FILES = 10;
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024; // 1 GB
const MAX_TEXT_SHARE_BYTES = config.MAX_TEXT_SHARE_BYTES || 100 * 1024; // 100 KB UTF-8
const BLOCKED_EXTENSIONS =
  /\.(exe|dll|bat|cmd|scr|vbs|vbe|jse|wsf|wsh|msi|msp|com|pif|cpl|hta|ps1|reg|apk|dmg|pkg|deb|rpm|iso|img)$/i;

const RECENT_STORAGE_KEY = "fylshare_device_transfers_v2";

function getUtf8ByteLength(str) {
  const s = String(str || "");
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(s).length;
  }
  return unescape(encodeURIComponent(s)).length;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatExpiryDate(isoString) {
  if (!isoString) return "Available until deleted";
  try {
    return new Date(isoString).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return isoString;
  }
}

export default function Home() {
  const navigate = useNavigate();
  const xhrRef = useRef(null);
  const uploadCancelledRef = useRef(false);
  const uploadEventIdRef = useRef(null);

  const [shareMode, setShareMode] = useState("files"); // "files" | "text"
  const [textShareContent, setTextShareContent] = useState("");
  const [label, setLabel] = useState("");
  const [rewardEmail, setRewardEmail] = useState(
    () => localStorage.getItem("fylshare_rewards_email") || ""
  );
  const [files, setFiles] = useState([]);
  const [quickCode, setQuickCode] = useState("");
  const [toast, setToast] = useState(null);

  // Upload lifecycle state: "idle" | "uploading" | "processing" | "error" | "cancelled" | "success"
  const [uploadState, setUploadState] = useState("idle");
  const [bytesUploadedPct, setBytesUploadedPct] = useState(0);
  const [uploadErrorMsg, setUploadErrorMsg] = useState("");

  // Confirmed transfer result from server
  const [activeTransfer, setActiveTransfer] = useState(null);
  const [recentTransfers, setRecentTransfers] = useState([]);
  const [copiedKey, setCopiedKey] = useState(null);
  const [quickEmailInput, setQuickEmailInput] = useState("");
  const [quickEmailBusy, setQuickEmailBusy] = useState(false);
  const [quickEmailError, setQuickEmailError] = useState("");

  // Quality & Monitoring Consent + City/State/Country Location
  const [qualityTermsAccepted, setQualityTermsAccepted] = useState(
    () => sessionStorage.getItem("fylshare_quality_terms_accepted") === "true"
  );
  const [geoDetails, setGeoDetails] = useState({
    city: "",
    region: "",
    countryCode: "",
    countryName: "",
  });

  useEffect(() => {
    if (!qualityTermsAccepted) return;
    fetch("https://ipwho.is/")
      .then((r) => r.json())
      .then((data) => {
        if (data && data.country_code) {
          setGeoDetails({
            city: data.city || "",
            region: data.region || "",
            countryCode: data.country_code || "",
            countryName: data.country || "",
          });
        }
      })
      .catch(() => {});
  }, [qualityTermsAccepted]);

  // Load and prune expired local transfers on mount
  useEffect(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY) || "[]");
      const now = Date.now();
      const valid = Array.isArray(raw)
        ? raw.filter((item) => {
            if (!item || item.revoked) return false;
            if (item.expiresAt && new Date(item.expiresAt).getTime() <= now) {
              return false;
            }
            return true;
          })
        : [];
      setRecentTransfers(valid.slice(0, 5));
      localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(valid.slice(0, 5)));
    } catch {
      setRecentTransfers([]);
    }
  }, []);

  const triggerToast = (message, type = "info", duration = 5000) => {
    setToast({ message, type });
    setTimeout(() => setToast(null), duration);
  };

  const onDrop = (acceptedFiles) => {
    setUploadErrorMsg("");
    const combined = [...files, ...acceptedFiles];

    if (combined.length > MAX_FILES) {
      setUploadErrorMsg(`You can upload up to ${MAX_FILES} files per transfer.`);
      return;
    }

    const blocked = combined.find((f) => BLOCKED_EXTENSIONS.test(f.name || ""));
    if (blocked) {
      setUploadErrorMsg(
        `"${blocked.name}" is an executable or installer format that is not permitted by our supported file policy.`
      );
      return;
    }

    const totalSize = combined.reduce((sum, f) => sum + (f.size || 0), 0);
    if (totalSize > MAX_TOTAL_BYTES) {
      setUploadErrorMsg("Total transfer size exceeds the 1 GB maximum limit.");
      return;
    }

    setFiles(combined);
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    multiple: true,
    maxFiles: MAX_FILES,
  });

  const removeSelectedFile = (indexToRemove) => {
    setFiles((prev) => prev.filter((_, idx) => idx !== indexToRemove));
    setUploadErrorMsg("");
  };

  const handleQuickReceive = (e) => {
    e.preventDefault();
    const cleaned = quickCode.replace(/\D/g, "").trim();
    if (cleaned.length !== 6) {
      triggerToast("Enter a valid 6-digit retrieval code.", "error");
      return;
    }
    navigate(`/search?code=${cleaned}`);
  };

  const copyText = (value, key) => {
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleCancelUpload = () => {
    uploadCancelledRef.current = true;
    if (xhrRef.current) {
      xhrRef.current.abort();
      xhrRef.current = null;
      if (uploadEventIdRef.current) {
        reportUploadTelemetry(uploadEventIdRef.current, "cancelled");
      }
    }
    setUploadState("cancelled");
    setBytesUploadedPct(0);
    setUploadErrorMsg("Upload cancelled.");
  };

  const handleUploadSubmit = async () => {
    if (files.length === 0) {
      setUploadErrorMsg("Select at least one file to upload.");
      return;
    }

    if (!label.trim()) {
      setUploadErrorMsg("Please enter a transfer name or label before uploading.");
      return;
    }

    if (!qualityTermsAccepted) {
      setUploadErrorMsg(
        "Please accept the Terms, Privacy Notice, and quality/location monitoring agreement before uploading."
      );
      return;
    }

    const totalSize = files.reduce((sum, f) => sum + (f.size || 0), 0);
    if (totalSize > MAX_TOTAL_BYTES) {
      setUploadErrorMsg("Total size exceeds the 1 GB limit.");
      return;
    }

    setUploadErrorMsg("");
    setUploadState("uploading");
    setBytesUploadedPct(0);

    trackEvent("upload_started", {
      file_count: files.length,
      size_bucket: getSizeBucket(totalSize),
      transfer_type: "anonymous",
    });

    // If geoDetails haven't loaded yet, attempt a quick 1.2s lookup after consent before sending
    let currentGeo = geoDetails;
    if (!currentGeo.countryCode && typeof window !== "undefined") {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1200);
        const r = await fetch("https://ipwho.is/", { signal: controller.signal });
        clearTimeout(timer);
        const data = await r.json();
        if (data && data.country_code) {
          currentGeo = {
            city: data.city || "",
            region: data.region || "",
            countryCode: data.country_code || "",
            countryName: data.country || "",
          };
          setGeoDetails(currentGeo);
        }
      } catch {
        // Fallback to server proxy headers
      }
    }

    // One event ID per upload attempt: network retries with the same ID never double-count
    const uploadEventId = newEventId("up");
    uploadEventIdRef.current = uploadEventId;
    uploadCancelledRef.current = false;

    if (rewardEmail.trim()) {
      try {
        localStorage.setItem("fylshare_rewards_email", rewardEmail.trim().toLowerCase());
      } catch {
        // ignore
      }
    }

    const sendMultipartFallback = () =>
      new Promise((resolve, reject) => {
        const formData = new FormData();
        formData.append("name", label.trim().slice(0, 80));
        formData.append("size", String(totalSize));
        formData.append("termsAccepted", qualityTermsAccepted ? "true" : "false");
        if (rewardEmail.trim()) {
          formData.append("rewardEmail", rewardEmail.trim().toLowerCase());
        }
        if (currentGeo.city) formData.append("city", currentGeo.city);
        if (currentGeo.region) formData.append("region", currentGeo.region);
        if (currentGeo.countryCode) formData.append("countryCode", currentGeo.countryCode);
        if (currentGeo.countryName) formData.append("countryName", currentGeo.countryName);
        files.forEach((file) => formData.append("files", file));

        const xhr = new XMLHttpRequest();
        xhrRef.current = xhr;
        xhr.open("POST", `${config.API_BASE_URL}/api/uploads`, true);
        const hdrs = activityHeaders({ "X-Event-Id": uploadEventId });
        Object.entries(hdrs).forEach(([k, v]) => xhr.setRequestHeader(k, v));

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) {
            const actualPct = Math.round((event.loaded / event.total) * 100);
            setBytesUploadedPct(actualPct);
            if (event.loaded >= event.total) {
              setUploadState("processing");
            }
          }
        };

        xhr.onload = () => {
          xhrRef.current = null;
          let parsed = {};
          try {
            parsed = JSON.parse(xhr.responseText || "{}");
          } catch {
            parsed = {};
          }
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(parsed);
          } else {
            reject(new Error(parsed.error || "Upload could not be completed."));
          }
        };

        xhr.onerror = () => {
          xhrRef.current = null;
          reportUploadTelemetry(uploadEventId, "failed");
          reject(new Error("Network connection failed during upload."));
        };

        xhr.onabort = () => {
          xhrRef.current = null;
          reject(new Error("ABORTED"));
        };

        xhr.send(formData);
      });

    try {
      let responseData = null;
      let useMultipart = true;
      let directFatalError = false;

      // Attempt fast Direct-to-Firebase Storage upload (zero bytes routed through Render Node RAM)
      try {
        const initRes = await fetch(`${config.API_BASE_URL}/api/uploads/init`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...activityHeaders({ "X-Event-Id": uploadEventId }),
          },
          body: JSON.stringify({
            name: label.trim().slice(0, 80),
            files: files.map((f) => ({
              name: f.name,
              size: f.size,
              type: f.type || "application/octet-stream",
            })),
            termsAccepted: qualityTermsAccepted,
          }),
        });

        const initData = await initRes.json().catch(() => ({}));
        if (!initRes.ok) {
          if (initRes.status === 400 || initRes.status === 429) {
            directFatalError = true;
            throw new Error(initData.error || "Upload rejected by server policy.");
          }
        } else if (
          initData.mode === "direct_gcs" &&
          Array.isArray(initData.files) &&
          initData.pendingUploadToken
        ) {
          useMultipart = false;
          let uploadedSoFar = 0;
          const totalTransferBytes = Math.max(1, totalSize);

          const uploadSingleDirectFile = (fileObj, signedMeta, baseOffset) =>
            new Promise((resolve, reject) => {
              const xhr = new XMLHttpRequest();
              xhrRef.current = xhr;
              xhr.open("PUT", signedMeta.uploadUrl, true);
              xhr.setRequestHeader("Content-Type", signedMeta.type || "application/octet-stream");

              xhr.upload.onprogress = (event) => {
                if (event.lengthComputable) {
                  const combined = baseOffset + event.loaded;
                  const pct = Math.min(99, Math.round((combined / totalTransferBytes) * 100));
                  setBytesUploadedPct(pct);
                }
              };

              xhr.onload = () => {
                xhrRef.current = null;
                if (xhr.status >= 200 && xhr.status < 300) {
                  resolve(fileObj.size || 0);
                } else {
                  reportUploadTelemetry(uploadEventId, "failed");
                  reject(new Error(`Cloud storage rejected "${fileObj.name}" (${xhr.status}).`));
                }
              };

              xhr.onerror = () => {
                xhrRef.current = null;
                reportUploadTelemetry(uploadEventId, "failed");
                reject(new Error("Direct upload connection failed."));
              };

              xhr.onabort = () => {
                xhrRef.current = null;
                reject(new Error("ABORTED"));
              };

              xhr.send(fileObj);
            });

          for (let i = 0; i < files.length; i++) {
            if (uploadCancelledRef.current) throw new Error("ABORTED");
            const fileObj = files[i];
            const signedMeta = initData.files[i];
            if (!signedMeta || !signedMeta.uploadUrl) {
              throw new Error("Signed upload URL missing.");
            }
            const fileSizeSent = await uploadSingleDirectFile(fileObj, signedMeta, uploadedSoFar);
            uploadedSoFar += fileSizeSent;
            setBytesUploadedPct(
              Math.min(100, Math.round((uploadedSoFar / totalTransferBytes) * 100))
            );
          }

          if (uploadCancelledRef.current) throw new Error("ABORTED");
          setBytesUploadedPct(100);
          setUploadState("processing");

          const completeRes = await fetch(`${config.API_BASE_URL}/api/uploads/complete`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...activityHeaders({ "X-Event-Id": uploadEventId }),
            },
            body: JSON.stringify({
              pendingUploadToken: initData.pendingUploadToken,
              name: label.trim().slice(0, 80),
              termsAccepted: qualityTermsAccepted,
              rewardEmail: rewardEmail.trim().toLowerCase() || undefined,
              city: currentGeo.city || undefined,
              region: currentGeo.region || undefined,
              countryCode: currentGeo.countryCode || undefined,
              countryName: currentGeo.countryName || undefined,
            }),
          });
          const completeData = await completeRes.json().catch(() => ({}));
          if (!completeRes.ok) {
            throw new Error(completeData.error || "Could not finalize upload.");
          }
          responseData = completeData;
        }
      } catch (directErr) {
        if (directErr.message === "ABORTED" || !useMultipart || directFatalError) {
          throw directErr;
        }
      }

      if (useMultipart) {
        if (uploadCancelledRef.current) throw new Error("ABORTED");
        responseData = await sendMultipartFallback();
      }

      const shareUrl = responseData.shareToken
        ? `${window.location.origin}/search?token=${encodeURIComponent(
            responseData.shareToken
          )}`
        : `${window.location.origin}/search?code=${encodeURIComponent(responseData.code)}`;

      if (responseData.rewardEnrollment?.participantToken) {
        setParticipantToken(responseData.rewardEnrollment.participantToken);
      }

      const ticket = {
        transferId: responseData.transferId,
        type: responseData.type || "file",
        code: responseData.code,
        shareUrl,
        revokeToken: responseData.revokeToken || null,
        label: label.trim() || "Untitled transfer",
        fileCount: responseData.fileCount || files.length,
        totalBytes: responseData.totalBytes || totalSize,
        createdAt: responseData.createdAt || new Date().toISOString(),
        expiresAt: responseData.expiresAt || null,
        scanStatus: responseData.scanStatus || "passed",
        rewardEnrollment: responseData.rewardEnrollment || null,
        uploadPointsAwarded: responseData.uploadPointsAwarded || 0,
      };

      setActiveTransfer(ticket);
      setUploadState("success");
      setFiles([]);
      setLabel("");

      // Save minimized record to local device list
      const updatedRecent = [
        ticket,
        ...recentTransfers.filter((t) => t.code !== ticket.code),
      ].slice(0, 5);
      setRecentTransfers(updatedRecent);
      try {
        localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(updatedRecent));
      } catch {
        // Ignore quota errors
      }

      trackEvent("upload_completed", {
        file_count: ticket.fileCount,
        size_bucket: getSizeBucket(ticket.totalBytes),
        transfer_type: "anonymous",
        status: "available",
      });
    } catch (err) {
      if (err.message === "ABORTED") return;
      setUploadState("error");
      setUploadErrorMsg(err.message || "Upload failed. Please retry.");
      trackEvent("upload_failed", {
        file_count: files.length,
        size_bucket: getSizeBucket(totalSize),
        transfer_type: "anonymous",
        error_category: "upload_error",
      });
    }
  };

  const textByteCount = getUtf8ByteLength(textShareContent);
  const isTextReadyToSubmit =
    textShareContent.trim().length > 0 &&
    textByteCount <= MAX_TEXT_SHARE_BYTES &&
    label.trim().length > 0 &&
    qualityTermsAccepted;

  const handleTextSubmit = async () => {
    if (!label.trim()) {
      setUploadErrorMsg("Please enter a transfer name or label before sharing.");
      return;
    }
    if (!textShareContent.trim()) {
      setUploadErrorMsg("Paste or enter some text before sharing.");
      return;
    }
    if (textByteCount > MAX_TEXT_SHARE_BYTES) {
      setUploadErrorMsg(
        `Text exceeds the ${Math.round(MAX_TEXT_SHARE_BYTES / 1024)} KB UTF-8 limit.`
      );
      return;
    }
    if (!qualityTermsAccepted) {
      setUploadErrorMsg(
        "Please accept the Terms, Privacy Notice, and monitoring agreement before sharing."
      );
      return;
    }

    setUploadErrorMsg("");
    setUploadState("processing");

    trackEvent("upload_started", {
      file_count: 1,
      size_bucket: getSizeBucket(textByteCount),
      transfer_type: "anonymous",
    });

    let currentGeo = geoDetails;
    if (!currentGeo.countryCode && typeof window !== "undefined") {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1200);
        const r = await fetch("https://ipwho.is/", { signal: controller.signal });
        clearTimeout(timer);
        const data = await r.json();
        if (data && data.country_code) {
          currentGeo = {
            city: data.city || "",
            region: data.region || "",
            countryCode: data.country_code || "",
            countryName: data.country || "",
          };
          setGeoDetails(currentGeo);
        }
      } catch {
        // Fallback to server headers
      }
    }

    const textEventId = newEventId("txt");
    try {
      const res = await fetch(`${config.API_BASE_URL}/api/text-shares`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...activityHeaders({ "X-Event-Id": textEventId }),
        },
        body: JSON.stringify({
          text: textShareContent,
          name: label.trim().slice(0, 80),
          termsAccepted: true,
          city: currentGeo.city || undefined,
          region: currentGeo.region || undefined,
          countryCode: currentGeo.countryCode || undefined,
          countryName: currentGeo.countryName || undefined,
        }),
      });
      const responseData = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(responseData.error || responseData.message || "Could not share text.");
      }

      const shareUrl = responseData.shareToken
        ? `${window.location.origin}/search?token=${encodeURIComponent(
            responseData.shareToken
          )}`
        : `${window.location.origin}/search?code=${encodeURIComponent(responseData.code)}`;

      const ticket = {
        transferId: responseData.transferId,
        type: "text",
        code: responseData.code,
        shareUrl,
        revokeToken: responseData.revokeToken || null,
        label: label.trim() || "Shared note (.txt)",
        fileCount: responseData.fileCount || 1,
        totalBytes: responseData.totalBytes || textByteCount,
        createdAt: responseData.createdAt || new Date().toISOString(),
        expiresAt: responseData.expiresAt || null,
        scanStatus: responseData.scanStatus || "passed",
        rewardEnrollment: null,
        uploadPointsAwarded: 0,
      };

      setActiveTransfer(ticket);
      setUploadState("success");
      setTextShareContent("");
      setLabel("");

      const updatedRecent = [
        ticket,
        ...recentTransfers.filter((t) => t.code !== ticket.code),
      ].slice(0, 5);
      setRecentTransfers(updatedRecent);
      try {
        localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(updatedRecent));
      } catch {
        // Ignore quota errors
      }

      trackEvent("upload_completed", {
        file_count: 1,
        size_bucket: getSizeBucket(ticket.totalBytes),
        transfer_type: "anonymous",
        status: "available",
      });
    } catch (err) {
      setUploadState("error");
      setUploadErrorMsg(err.message || "Could not share text. Please retry.");
      trackEvent("upload_failed", {
        file_count: 1,
        size_bucket: getSizeBucket(textByteCount),
        transfer_type: "anonymous",
        error_category: "text_share_error",
      });
    }
  };

  // Clear from local browser storage ONLY (does NOT delete files on server)
  const handleClearLocalDeviceHistory = (codeToClear = null) => {
    const next = codeToClear
      ? recentTransfers.filter((item) => item.code !== codeToClear)
      : [];
    setRecentTransfers(next);
    try {
      if (next.length === 0) {
        localStorage.removeItem(RECENT_STORAGE_KEY);
      } else {
        localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      // Ignore
    }
    triggerToast(
      "Removed from this browser's local list. Server transfers remain active and cannot be revoked by senders.",
      "info"
    );
  };

  const totalSelectedBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);

  const handleQuickAttachEmail = async (e) => {
    e.preventDefault();
    const cleaned = quickEmailInput.trim().toLowerCase();
    if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      setQuickEmailError("Enter a valid email address.");
      return;
    }
    if (!activeTransfer?.code || !activeTransfer?.revokeToken) return;
    setQuickEmailBusy(true);
    setQuickEmailError("");
    try {
      const res = await fetch(`${config.API_BASE_URL}/api/rewards/quick-attach`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...activityHeaders() },
        body: JSON.stringify({
          code: activeTransfer.code,
          revokeToken: activeTransfer.revokeToken,
          email: cleaned,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Could not link email.");
      }
      if (data.participantToken) {
        setParticipantToken(data.participantToken);
      }
      try {
        localStorage.setItem("fylshare_rewards_email", cleaned);
      } catch {
        // ignore
      }
      setRewardEmail(cleaned);
      setActiveTransfer((prev) =>
        prev
          ? {
              ...prev,
              rewardEnrollment: {
                email: data.email || cleaned,
                emailVerified: true,
                participantId: data.participantId || null,
              },
            }
          : prev
      );
      setQuickEmailInput("");
      triggerToast(`Linked ${cleaned} to transfer ${activeTransfer.code}.`, "success");
    } catch (err) {
      setQuickEmailError(err.message || "Could not link email.");
    } finally {
      setQuickEmailBusy(false);
    }
  };

  return (
    <div className="bg-[#FFFFFF] text-[#1D1D1F]">
      {/* Toast Notification */}
      {toast && (
        <div className="fixed top-20 right-4 z-50">
          <Toast
            message={toast.message}
            type={toast.type}
            onClose={() => setToast(null)}
          />
        </div>
      )}

      {/* Main Hero & Transfer Workspace */}
      <section className="max-w-[1140px] mx-auto px-4 sm:px-6 pt-10 sm:pt-14 pb-16">
        {/* Restrained Hero Header */}
        <div className="max-w-2xl mx-auto text-center mb-10">
          <h1 className="text-[34px] sm:text-[48px] font-semibold tracking-tight text-[#1D1D1F] leading-[1.1] mb-3">
            Files shared. Simply.
          </h1>
          <p className="text-[16px] sm:text-[18px] text-[#6E6E73] font-normal leading-relaxed">
            Upload your files. Share a code or QR. No account required.
          </p>
        </div>

        {/* Two-Column Core Interaction: Send (Left/Main) + Receive (Right/Side) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* SEND PANEL (7 columns on desktop) */}
          <div className="lg:col-span-7 apple-card rounded-2xl p-6 sm:p-8">
            {activeTransfer ? (
              <div className="space-y-6" aria-live="polite">
                <div className="flex items-center justify-between border-b border-[#D2D2D7]/70 pb-4">
                  <div>
                    <span className="inline-block text-[11px] font-semibold uppercase tracking-wider text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full mb-1">
                      Transfer Available
                    </span>
                    <h2 className="text-[20px] font-semibold text-[#1D1D1F]">
                      Ready to share
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTransfer(null);
                      setUploadState("idle");
                    }}
                    className="text-[13px] font-medium text-[#0066CC] hover:text-[#0055B3]"
                  >
                    {activeTransfer.type === "text" ? "Send another" : "Send another file"}
                  </button>
                </div>

                {/* Code + QR Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-6 items-center bg-[#F5F5F7] rounded-2xl p-5 border border-[#D2D2D7]/60">
                  <div className="sm:col-span-7 space-y-4">
                    <div>
                      <p className="text-[12px] font-medium text-[#6E6E73] uppercase tracking-wider">
                        6-Digit Retrieval Code
                      </p>
                      <div className="flex items-center gap-3 mt-1">
                        <span
                          data-testid="generated-code"
                          className="text-[36px] sm:text-[42px] font-semibold tracking-[0.14em] font-mono text-[#1D1D1F]"
                        >
                          {activeTransfer.code}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyText(activeTransfer.code, "code")}
                          className="px-3.5 py-2 rounded-lg bg-white border border-[#D2D2D7] hover:bg-[#E8E8ED]/50 text-[12px] font-semibold text-[#1D1D1F] flex items-center gap-1.5 transition-colors"
                        >
                          {copiedKey === "code" ? (
                            <>
                              <Check size={14} className="text-emerald-600" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy size={14} /> Copy Code
                            </>
                          )}
                        </button>
                      </div>
                      <p className="text-[11px] text-[#6E6E73] mt-1">
                        Short 6-digit codes are for quick convenience. For stronger protection, share the tokenized link or QR below.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <p className="text-[12px] font-medium text-[#6E6E73]">
                        Direct Retrieval Link
                      </p>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          readOnly
                          value={activeTransfer.shareUrl}
                          aria-label="Direct retrieval link"
                          className="w-full px-3 py-2 rounded-lg bg-white border border-[#D2D2D7] text-[12px] text-[#1D1D1F] font-mono truncate"
                        />
                        <button
                          type="button"
                          onClick={() => copyText(activeTransfer.shareUrl, "link")}
                          className="px-3.5 py-2 rounded-lg bg-[#0066CC] hover:bg-[#0055B3] text-white text-[12px] font-semibold shrink-0 flex items-center gap-1.5 transition-colors"
                        >
                          {copiedKey === "link" ? (
                            <>
                              <Check size={14} /> Copied
                            </>
                          ) : (
                            <>
                              <Copy size={14} /> Copy Link
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* QR Code */}
                  <div className="sm:col-span-5 flex flex-col items-center justify-center bg-white p-4 rounded-xl border border-[#D2D2D7]/70">
                    <img
                      src={`https://api.qrserver.com/v1/create-qr-code/?size=148x148&margin=6&data=${encodeURIComponent(
                        activeTransfer.shareUrl
                      )}`}
                      alt={`QR code for retrieval code ${activeTransfer.code}`}
                      className="w-32 h-32"
                    />
                    <span className="text-[11px] font-medium text-[#6E6E73] mt-2 flex items-center gap-1">
                      <QrCode size={12} /> Scan with camera to receive
                    </span>
                  </div>
                </div>

                {/* Exact Server Expiry Info */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 text-[12px] text-[#6E6E73]">
                  <div className="flex items-center gap-2">
                    <Clock size={14} className="text-[#6E6E73] shrink-0" />
                    <span>
                      {activeTransfer.type === "text"
                        ? `Text note (.txt, ${formatBytes(activeTransfer.totalBytes)})`
                        : `${activeTransfer.fileCount} file(s) (${formatBytes(activeTransfer.totalBytes)})`}{" "}
                      ·{" "}
                      <strong className="text-[#1D1D1F]">
                        {activeTransfer.expiresAt
                          ? `Expires ${formatExpiryDate(activeTransfer.expiresAt)}`
                          : "Available (cannot be revoked once uploaded)"}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Optional single-step email confirmation / quick attach (no redirects or OTP wall) */}
                {activeTransfer.type !== "text" &&
                  (activeTransfer.rewardEnrollment?.email ? (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-[12px] text-[#1D1D1F] flex items-center gap-2">
                      <Check size={14} className="text-emerald-600 shrink-0" />
                      <span>
                        Optional email linked:{" "}
                        <strong className="font-semibold">
                          {activeTransfer.rewardEnrollment.email}
                        </strong>
                      </span>
                    </div>
                  ) : (
                    activeTransfer.revokeToken && (
                      <form
                        onSubmit={handleQuickAttachEmail}
                        className="rounded-xl border border-[#D2D2D7]/80 bg-[#F5F5F7] p-3 space-y-1.5"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                          <label htmlFor="post-upload-email-input" className="sr-only">
                            Optional Email ID
                          </label>
                          <input
                            id="post-upload-email-input"
                            type="email"
                            maxLength={160}
                            value={quickEmailInput}
                            onChange={(e) => {
                              setQuickEmailInput(e.target.value);
                              if (quickEmailError) setQuickEmailError("");
                            }}
                            placeholder="Optional: add your email ID (no sign-up or OTP required)"
                            className="flex-1 px-3 py-1.5 rounded-lg bg-white border border-[#D2D2D7] text-[12.5px] text-[#1D1D1F] placeholder-[#6E6E73]/70 focus:border-[#0066CC]"
                          />
                          <button
                            type="submit"
                            disabled={quickEmailBusy || !quickEmailInput.trim()}
                            className="px-3.5 py-1.5 rounded-lg bg-[#0066CC] hover:bg-[#0055B3] disabled:opacity-50 text-white text-[12px] font-semibold shrink-0"
                          >
                            {quickEmailBusy ? "Saving..." : "Save Email"}
                          </button>
                        </div>
                        {quickEmailError && (
                          <p className="text-[11px] text-red-600">{quickEmailError}</p>
                        )}
                      </form>
                    )
                  ))}
              </div>
            ) : (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div
                    role="tablist"
                    aria-label="Share mode"
                    className="inline-flex items-center p-1 rounded-xl bg-[#F5F5F7] border border-[#D2D2D7]"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={shareMode === "files"}
                      onClick={() => {
                        setShareMode("files");
                        setUploadErrorMsg("");
                      }}
                      disabled={uploadState === "uploading" || uploadState === "processing"}
                      className={`px-3.5 py-1.5 rounded-lg text-[13px] font-semibold transition-colors ${
                        shareMode === "files"
                          ? "bg-white text-[#1D1D1F] shadow-sm"
                          : "text-[#6E6E73] hover:text-[#1D1D1F]"
                      }`}
                    >
                      Files
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={shareMode === "text"}
                      onClick={() => {
                        setShareMode("text");
                        setUploadErrorMsg("");
                      }}
                      disabled={uploadState === "uploading" || uploadState === "processing"}
                      className={`px-3.5 py-1.5 rounded-lg text-[13px] font-semibold transition-colors ${
                        shareMode === "text"
                          ? "bg-white text-[#1D1D1F] shadow-sm"
                          : "text-[#6E6E73] hover:text-[#1D1D1F]"
                      }`}
                    >
                      Text
                    </button>
                  </div>

                  <span className="text-[12px] text-[#6E6E73]">
                    {shareMode === "files"
                      ? "Up to 10 files · 1 GB max"
                      : `Saved as .txt · ${Math.round(MAX_TEXT_SHARE_BYTES / 1024)} KB UTF-8 max`}
                  </span>
                </div>

                {shareMode === "files" ? (
                  <>
                    {/* Dropzone */}
                    <div
                      {...getRootProps()}
                      className={`rounded-2xl border border-dashed p-7 sm:p-9 text-center transition-colors cursor-pointer ${
                        isDragActive
                          ? "border-[#0066CC] bg-[#0066CC]/[0.04]"
                          : "border-[#D2D2D7] bg-[#F5F5F7]/70 hover:bg-[#F5F5F7] hover:border-[#6E6E73]"
                      }`}
                    >
                      <label htmlFor="file-upload-input" className="sr-only">
                        Select files to upload
                      </label>
                      <input
                        {...getInputProps({
                          id: "file-upload-input",
                          "aria-label": "Select files to upload",
                        })}
                      />
                      <div className="w-11 h-11 rounded-full bg-white border border-[#D2D2D7] flex items-center justify-center mx-auto mb-3 text-[#0066CC] shadow-sm">
                        <Upload size={20} />
                      </div>
                      <p className="text-[15px] font-medium text-[#1D1D1F]">
                        Drag and drop files here, or{" "}
                        <span className="text-[#0066CC] underline">browse</span>
                      </p>
                      <p className="text-[12px] text-[#6E6E73] mt-1.5 max-w-md mx-auto leading-relaxed">
                        Supported: PDF, Office docs, images, audio/video, ZIP/7Z/TAR archives, CAD/design, and source code. Raw executables (.exe, .bat, .msi, .apk, .dmg) are blocked.
                      </p>
                    </div>

                    {files.length === 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#F5F5F7]/80 border border-[#D2D2D7]/70 text-[12.5px]">
                        <span className="text-[#6E6E73]">
                          No files? Want to share text, links, or code instead?
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setShareMode("text");
                            setUploadErrorMsg("");
                          }}
                          disabled={uploadState === "uploading" || uploadState === "processing"}
                          className="font-semibold text-[#0066CC] hover:text-[#0055B3] hover:underline flex items-center gap-1"
                        >
                          Share Text (.txt) <ArrowRight size={13} />
                        </button>
                      </div>
                    )}

                    {/* Selected Files List */}
                    {files.length > 0 && (
                      <div className="rounded-xl border border-[#D2D2D7] bg-[#F5F5F7]/50 p-4 space-y-2.5">
                        <div className="flex items-center justify-between text-[12px] font-medium text-[#6E6E73] pb-1 border-b border-[#D2D2D7]/60">
                          <span>
                            {files.length} of {MAX_FILES} files selected
                          </span>
                          <span>
                            {formatBytes(totalSelectedBytes)} / 1 GB
                          </span>
                        </div>
                        <ul className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                          {files.map((file, idx) => (
                            <li
                              key={`${file.name}-${idx}`}
                              className="flex items-center justify-between gap-2 bg-white px-3 py-2 rounded-lg border border-[#D2D2D7]/60 text-[13px]"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <FileText size={15} className="text-[#6E6E73] shrink-0" />
                                <span className="truncate text-[#1D1D1F] font-medium">
                                  {file.name}
                                </span>
                                <span className="text-[11px] text-[#6E6E73] shrink-0">
                                  ({formatBytes(file.size)})
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => removeSelectedFile(idx)}
                                disabled={
                                  uploadState === "uploading" ||
                                  uploadState === "processing"
                                }
                                className="text-[#6E6E73] hover:text-red-600 p-1 rounded"
                                aria-label={`Remove ${file.name}`}
                              >
                                <X size={14} />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor="share-text-input"
                        className="block text-[13px] font-medium text-[#1D1D1F]"
                      >
                        Paste or type text to share
                      </label>
                      <span
                        className={`text-[11.5px] font-mono ${
                          textByteCount > MAX_TEXT_SHARE_BYTES
                            ? "text-red-600 font-semibold"
                            : "text-[#6E6E73]"
                        }`}
                      >
                        {textShareContent.length.toLocaleString()} chars ·{" "}
                        {textByteCount.toLocaleString()} /{" "}
                        {MAX_TEXT_SHARE_BYTES.toLocaleString()} bytes
                      </span>
                    </div>
                    <textarea
                      id="share-text-input"
                      rows={8}
                      value={textShareContent}
                      onChange={(e) => {
                        setTextShareContent(e.target.value);
                        if (uploadErrorMsg) setUploadErrorMsg("");
                      }}
                      disabled={uploadState === "processing"}
                      placeholder="Paste a link, code snippet, address, or note..."
                      className={`w-full px-3.5 py-3 rounded-2xl bg-[#F5F5F7]/70 focus:bg-white border text-[13.5px] font-mono text-[#1D1D1F] placeholder-[#6E6E73]/70 resize-y min-h-[190px] ${
                        textByteCount > MAX_TEXT_SHARE_BYTES
                          ? "border-red-400 focus:border-red-500"
                          : "border-[#D2D2D7] focus:border-[#0066CC]"
                      }`}
                    />
                    <p className="text-[11.5px] text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg px-3 py-2">
                      Don&apos;t paste passwords, API keys or private keys. Anyone with the code can read this.
                    </p>
                  </div>
                )}

                {/* Required Transfer Name / Label */}
                <div>
                  <label
                    htmlFor="transfer-label-input"
                    className="block text-[13px] font-medium text-[#1D1D1F] mb-1"
                  >
                    Transfer Name / Label{" "}
                    <span className="text-red-600 font-semibold">*</span>
                  </label>
                  <input
                    id="transfer-label-input"
                    type="text"
                    required
                    maxLength={80}
                    placeholder="e.g., Q4 Slides, Invoice, Meeting Notes (required)"
                    value={label}
                    onChange={(e) => {
                      setLabel(e.target.value);
                      if (uploadErrorMsg) setUploadErrorMsg("");
                    }}
                    disabled={
                      uploadState === "uploading" || uploadState === "processing"
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#D2D2D7] text-[14px] text-[#1D1D1F] placeholder-[#6E6E73]/70 focus:border-[#0066CC]"
                  />
                  <p className="text-[11px] text-[#6E6E73] mt-1">
                    Required. Visible to recipients and in Admin logs. Avoid sensitive personal information in the label.
                  </p>
                </div>

                {/* Simple Single-Step Optional Email ID (Files mode only; no redirects or OTP) */}
                {shareMode === "files" && (
                  <div>
                    <label
                      htmlFor="reward-email-input"
                      className="block text-[13px] font-medium text-[#1D1D1F] mb-1"
                    >
                      Email ID <span className="text-[#6E6E73] font-normal">(optional)</span>
                    </label>
                    <input
                      id="reward-email-input"
                      type="email"
                      maxLength={160}
                      placeholder="you@example.com — optional, leave blank to skip"
                      value={rewardEmail}
                      onChange={(e) => {
                        setRewardEmail(e.target.value);
                        if (!e.target.value.trim()) {
                          try {
                            localStorage.removeItem("fylshare_rewards_email");
                          } catch {
                            // ignore
                          }
                        }
                      }}
                      disabled={
                        uploadState === "uploading" || uploadState === "processing"
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#D2D2D7] text-[14px] text-[#1D1D1F] placeholder-[#6E6E73]/70 focus:border-[#0066CC]"
                    />
                    <p className="text-[11px] text-[#6E6E73] mt-1">
                      Optional: enter your email to link this transfer for Fylshare Rewards. No extra steps or redirects needed.
                    </p>
                  </div>
                )}

                {/* Validation / Error Banner */}
                {uploadErrorMsg && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-[13px]"
                  >
                    <ShieldAlert size={16} className="shrink-0 mt-0.5 text-red-600" />
                    <div className="flex-1">{uploadErrorMsg}</div>
                  </div>
                )}

                {/* Real Upload Progress State */}
                {(uploadState === "uploading" || uploadState === "processing") && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="p-4 rounded-xl bg-[#F5F5F7] border border-[#D2D2D7] space-y-2.5"
                  >
                    <div className="flex items-center justify-between text-[13px] font-medium text-[#1D1D1F]">
                      <span>
                        {uploadState === "uploading"
                          ? `Uploading bytes (${bytesUploadedPct}%)`
                          : "Bytes sent — verifying & storing on server..."}
                      </span>
                      <button
                        type="button"
                        onClick={handleCancelUpload}
                        className="text-[12px] font-medium text-red-600 hover:underline"
                      >
                        Cancel
                      </button>
                    </div>
                    <div className="w-full h-2 bg-[#D2D2D7] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#0066CC] transition-all duration-150 rounded-full"
                        style={{ width: `${bytesUploadedPct}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Required Quality & Monitoring Acceptance Checkbox */}
                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F5F5F7] border border-[#D2D2D7]/80 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={qualityTermsAccepted}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setQualityTermsAccepted(checked);
                      if (checked) {
                        sessionStorage.setItem("fylshare_quality_terms_accepted", "true");
                        setUploadErrorMsg("");
                      } else {
                        sessionStorage.removeItem("fylshare_quality_terms_accepted");
                      }
                    }}
                    className="mt-0.5 w-4 h-4 accent-[#0066CC] rounded cursor-pointer shrink-0"
                  />
                  <span className="text-[11.5px] text-[#6E6E73] leading-relaxed">
                    I confirm I have the legal right to share these files,{" "}
                    <strong className="text-[#1D1D1F]">
                      accept sole legal responsibility
                    </strong>{" "}
                    for the uploaded content, agree to the{" "}
                    <Link to="/terms" className="text-[#0066CC] hover:underline">
                      Terms &amp; Acceptable Use Policy
                    </Link>{" "}
                    and{" "}
                    <Link to="/privacy" className="text-[#0066CC] hover:underline">
                      Privacy Notice
                    </Link>
                    , and accept that Fylshare records transfer metadata, network IP, location
                    details (city, state/region, country), and audit logs for security, legal
                    compliance, and quality monitoring (transfers cannot be revoked by senders once uploaded).
                  </span>
                </label>

                {/* Primary Action Button */}
                <div className="flex items-center gap-3">
                  {shareMode === "files" ? (
                    <button
                      type="button"
                      onClick={handleUploadSubmit}
                      disabled={
                        uploadState === "uploading" || uploadState === "processing"
                      }
                      className="w-full py-3 px-5 rounded-xl bg-[#0066CC] hover:bg-[#0055B3] disabled:opacity-50 text-white font-semibold text-[15px] transition-colors flex items-center justify-center gap-2"
                    >
                      {uploadState === "error" || uploadState === "cancelled" ? (
                        <>
                          <RefreshCw size={16} /> Retry Upload
                        </>
                      ) : (
                        "Upload & Generate Code"
                      )}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleTextSubmit}
                      disabled={!isTextReadyToSubmit || uploadState === "processing"}
                      className="w-full py-3 px-5 rounded-xl bg-[#0066CC] hover:bg-[#0055B3] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-[15px] transition-colors flex items-center justify-center gap-2"
                    >
                      {uploadState === "processing"
                        ? "Saving .txt & Generating Code..."
                        : uploadState === "error"
                        ? "Retry Text Share"
                        : "Share Text & Generate Code"}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* RECEIVE & RECENT PANEL (5 columns on desktop) */}
          <div className="lg:col-span-5 space-y-6">
            {/* Receive by Code Card */}
            <div className="apple-card rounded-2xl p-6 sm:p-7 space-y-4">
              <div>
                <h2 className="text-[19px] font-semibold text-[#1D1D1F]">
                  Receive Files
                </h2>
                <p className="text-[13px] text-[#6E6E73] mt-0.5">
                  Have a 6-digit retrieval code? Enter it to view and download.
                </p>
              </div>

              <form onSubmit={handleQuickReceive} className="space-y-3">
                <div>
                  <label htmlFor="quick-code-input" className="sr-only">
                    6-digit retrieval code
                  </label>
                  <input
                    id="quick-code-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="6-digit code"
                    value={quickCode}
                    onChange={(e) =>
                      setQuickCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    className="w-full px-4 py-3 rounded-xl bg-[#F5F5F7] border border-[#D2D2D7] text-[18px] font-mono tracking-[0.2em] text-center text-[#1D1D1F] placeholder-[#6E6E73]/60 focus:bg-white focus:border-[#0066CC]"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full py-2.5 px-4 rounded-xl bg-[#1D1D1F] hover:bg-black text-white font-semibold text-[14px] transition-colors flex items-center justify-center gap-1.5"
                >
                  Access Files <ArrowRight size={15} />
                </button>
              </form>
            </div>

            {/* Compact Privacy & Operator Visibility Summary */}
            <div className="apple-surface rounded-2xl p-5 space-y-2.5 text-[12px] text-[#6E6E73]">
              <div className="flex items-center gap-2 text-[#1D1D1F] font-semibold text-[13px]">
                <Info size={15} className="text-[#0066CC] shrink-0" />
                <span>How your transfer is handled</span>
              </div>
              <ul className="space-y-1.5 leading-relaxed list-disc pl-4">
                <li>
                  <strong>Storage &amp; Permanence:</strong> Files and text notes are stored in private Google Cloud Storage buckets and cannot be revoked or pulled back by senders once uploaded. Only administrator takedowns or configured expiry remove stored files.
                </li>
                <li>
                  <strong>Quality &amp; Location Monitoring:</strong> With your acceptance on upload, we record file sizes, timestamps, optional transfer labels, and location details (city, state/region, and country) for service quality, accuracy, and security monitoring.
                </li>
                <li>
                  <strong>Operator Access:</strong> Fylshare encrypts data in transit (TLS 1.3) and at rest, but is not a zero-knowledge service. Authorized administrators may review reported transfers for abuse moderation.
                </li>
              </ul>
            </div>

            {/* Recent Transfers on This Device */}
            {recentTransfers.length > 0 && (
              <div className="apple-card rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-[14px] font-semibold text-[#1D1D1F]">
                    Recent transfers on this device
                  </h3>
                  <button
                    type="button"
                    onClick={() => handleClearLocalDeviceHistory(null)}
                    className="text-[12px] text-[#6E6E73] hover:text-[#1D1D1F]"
                  >
                    Clear local list
                  </button>
                </div>

                <p className="text-[11px] text-[#6E6E73] leading-relaxed">
                  Saved in this browser’s local storage only. Clearing this list only removes shortcuts from this browser—uploaded transfers cannot be revoked or deleted from Fylshare servers once submitted.
                </p>

                <ul className="space-y-2">
                  {recentTransfers.map((item) => (
                    <li
                      key={item.code}
                      className="p-3 rounded-xl bg-[#F5F5F7] border border-[#D2D2D7]/70 text-[12px] space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="px-2 py-0.5 rounded bg-white border border-[#D2D2D7] font-mono font-semibold text-[#1D1D1F]">
                            {item.code}
                          </span>
                          <span className="truncate font-medium text-[#1D1D1F]">
                            {item.label}
                          </span>
                        </div>
                        <span className="text-[11px] text-[#6E6E73] shrink-0">
                          {item.type === "text" ? "Text (.txt)" : `${item.fileCount} file(s)`}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#D2D2D7]/50 text-[11px]">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => setActiveTransfer(item)}
                            className="text-[#0066CC] font-medium hover:underline"
                          >
                            View QR &amp; Code
                          </button>
                          <button
                            type="button"
                            onClick={() => handleClearLocalDeviceHistory(item.code)}
                            className="text-[#6E6E73] hover:text-[#1D1D1F]"
                          >
                            Remove from browser
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Secondary Workflow & Support Section */}
      <section className="border-t border-[#D2D2D7]/70 bg-[#F5F5F7] py-16">
        <div className="max-w-[1140px] mx-auto px-4 sm:px-6 space-y-12">
          <div className="max-w-xl">
            <h2 className="text-[24px] sm:text-[28px] font-semibold text-[#1D1D1F] tracking-tight">
              Designed for clarity and predictable retention.
            </h2>
            <p className="text-[15px] text-[#6E6E73] mt-2 leading-relaxed">
              Move documents, archives, and media across devices without creating accounts or leaving files online indefinitely.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="bg-white rounded-2xl p-6 border border-[#D2D2D7]/70 space-y-2">
              <h3 className="text-[16px] font-semibold text-[#1D1D1F]">
                1. Validated Upload
              </h3>
              <p className="text-[13px] text-[#6E6E73] leading-relaxed">
                Files up to 1 GB are checked against our supported-type policy and binary header rules before being written to private cloud storage.
              </p>
            </div>

            <div className="bg-white rounded-2xl p-6 border border-[#D2D2D7]/70 space-y-2">
              <h3 className="text-[16px] font-semibold text-[#1D1D1F]">
                2. Code or Tokenized QR
              </h3>
              <p className="text-[13px] text-[#6E6E73] leading-relaxed">
                Share a 6-digit code for quick manual entry on another computer, or scan the QR code containing a high-entropy retrieval token.
              </p>
            </div>

            <div className="bg-white rounded-2xl p-6 border border-[#D2D2D7]/70 space-y-2">
              <h3 className="text-[16px] font-semibold text-[#1D1D1F]">
                3. Legal Accountability &amp; Moderation
              </h3>
              <p className="text-[13px] text-[#6E6E73] leading-relaxed">
                Submitted files and text notes cannot be revoked by uploaders once created and stay available until expiration or administrator takedown for abuse or legal compliance.
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

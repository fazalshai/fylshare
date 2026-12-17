import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App, {
  AppContent,
  AD_REDUCTION_END_MS,
  shouldLoadMonetagForSession,
} from "./App";
import RewardsInvite from "./RewardsInvite";
import {
  sanitizeUrlForAnalytics,
  sanitizeEventParams,
  setAnalyticsConsent,
  getAnalyticsConsent,
  trackEvent,
} from "./analytics";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  jest.restoreAllMocks();
});

test("1. Analytics module redacts codes, tokens, filenames, labels, PINs, and excludes /admin", () => {
  // Admin routes are excluded (return null)
  expect(sanitizeUrlForAnalytics("/admin")).toBeNull();
  expect(sanitizeUrlForAnalytics("/admin/transfers")).toBeNull();

  // Query parameters and 6-digit codes/tokens in paths are stripped/redacted
  expect(sanitizeUrlForAnalytics("/search?code=687179&token=secret12345678901234")).toBe(
    "/search"
  );
  expect(sanitizeUrlForAnalytics("/uploads/687179")).toBe("/uploads/[redacted_code]");

  // Forbidden parameters are stripped from GA4 events
  const sanitized = sanitizeEventParams({
    file_count: 6,
    size_bucket: "1-10MB",
    transfer_type: "anonymous",
    status: "available",
    code: "687179",
    token: "secret_share_token",
    pin: "9948",
    filename: "confidential_cv.pdf",
    label: "Abhishek",
    email: "user@example.com",
    downloadUrl: "https://storage.googleapis.com/secret",
  });

  expect(sanitized).toEqual({
    file_count: 6,
    size_bucket: "1-10MB",
    transfer_type: "anonymous",
    status: "available",
  });
  expect(sanitized.code).toBeUndefined();
  expect(sanitized.filename).toBeUndefined();
  expect(sanitized.label).toBeUndefined();
  expect(sanitized.pin).toBeUndefined();
});

test("2. Analytics consent defaults to undecided and respects explicit Decline vs Accept", () => {
  expect(getAnalyticsConsent()).toBeNull();

  setAnalyticsConsent("denied");
  expect(getAnalyticsConsent()).toBe("denied");

  // Disallowed event names are ignored
  expect(trackEvent("arbitrary_unapproved_event", { file_count: 1 })).toBeNull();
});

test("3. Homepage renders Apple-restrained Transfer & Receive interface without blocking legal wall", () => {
  render(<App />);

  expect(screen.getByText(/Files shared\. Simply\./i)).toBeInTheDocument();
  expect(
    screen.getByText(/Upload your files\. Share a code or QR\. No account required\./i)
  ).toBeInTheDocument();
  expect(screen.getByLabelText(/Transfer Name \/ Label/i)).toBeInTheDocument();
  expect(
    screen.getByText(/Avoid sensitive personal information in the label/i)
  ).toBeInTheDocument();

  // Optional analytics consent bar has both Decline and Accept buttons without blocking upload
  expect(screen.getByRole("button", { name: /Decline/i })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Accept Analytics/i })).toBeInTheDocument();
});

test("4. Recent transfers on this device allows local browser removal without any server revoke/delete option", async () => {
  const futureExpiry = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  localStorage.setItem(
    "fylshare_device_transfers_v2",
    JSON.stringify([
      {
        transferId: "tr_test_1",
        code: "123456",
        shareUrl: "https://fylshare.com/search?token=tok_1234567890123456",
        revokeToken: "rev_12345678901234567890",
        label: "Synthetic Package",
        fileCount: 3,
        totalBytes: 1048576,
        expiresAt: futureExpiry,
      },
    ])
  );

  render(<App />);

  expect(screen.getByText(/Recent transfers on this device/i)).toBeInTheDocument();
  expect(screen.getByText("123456")).toBeInTheDocument();
  expect(screen.getByText("Synthetic Package")).toBeInTheDocument();

  // Local browser removal exists, while sender server revoke/delete buttons do not
  const removeLocalBtn = screen.getByRole("button", { name: /Remove from browser/i });
  expect(removeLocalBtn).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Delete server files/i })).toBeNull();
  expect(screen.queryByRole("button", { name: /Revoke transfer/i })).toBeNull();

  // Clicking "Remove from browser" clears local storage cleanly
  fireEvent.click(removeLocalBtn);
  await waitFor(() => {
    expect(screen.queryByText("Synthetic Package")).not.toBeInTheDocument();
  });
});

test("5. Admin Console requires server authentication and displays separated Transfer vs File totals", async () => {
  jest.spyOn(global, "fetch").mockImplementation((url) => {
    if (String(url).includes("/api/admin/login")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          token: "signed_test_token",
          user: { username: "admin_operator", role: "admin" },
        }),
      });
    }
    if (String(url).includes("/api/admin/session")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          authenticated: true,
          user: { username: "admin_operator", role: "admin" },
        }),
      });
    }
    if (String(url).includes("/api/admin/transfers")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          items: [
            {
              id: "1",
              transferId: "tr_multi_6",
              transferType: "anonymous",
              label: "Six File Package",
              uploaderEmail: "sender_visible@example.com",
              fileCount: 6,
              totalBytes: 6291456,
              status: "available",
              createdAt: "2026-11-15T17:03:21.014Z",
              expiresAt: "2026-11-17T17:03:21.014Z",
              countryCode: "IN",
              countryName: "India",
              locationSource: "legacy_record",
              deviceCategory: "desktop",
              retrievalCount: 2,
              downloadServedCount: 4,
              files: [],
            },
            {
              id: "2",
              transferId: "tr_unknown_loc",
              transferType: "anonymous",
              label: "Expired Transfer",
              fileCount: 1,
              totalBytes: 512000,
              status: "expired",
              createdAt: "2026-11-12T10:00:00.000Z",
              expiresAt: "2026-11-14T10:00:00.000Z",
              countryCode: null,
              countryName: "Unknown",
              locationSource: "unknown",
              deviceCategory: "mobile",
              retrievalCount: 1,
              downloadServedCount: 1,
              files: [],
            },
          ],
          pagination: {
            page: 1,
            pageSize: 25,
            totalItems: 2,
            totalPages: 1,
            hasNextPage: false,
            hasPrevPage: false,
          },
          totals: {
            totalTransfers: 2,
            totalFiles: 7,
            totalBytes: 6803456,
            activeTransfers: 1,
            activeFiles: 6,
            historicalTransfers: 1,
            cleanupPendingCount: 0,
            totalWorkspaces: 4,
            openReportsCount: 0,
          },
          countryBreakdown: [
            { countryCode: "IN", countryName: "India", transfers: 1, files: 6, bytes: 6291456 },
            { countryCode: null, countryName: "Unknown", transfers: 1, files: 1, bytes: 512000 },
          ],
          dailySeries: [
            { date: "2026-11-15", transfers: 1, files: 6, bytes: 6291456 },
            { date: "2026-11-12", transfers: 1, files: 1, bytes: 512000 },
          ],
          trackingMetadata: {
            earliestRetainedRecordAt: "2026-11-12T10:00:00.000Z",
            selectedTimezone: "Asia/Dubai",
            note: "Active file contents expire after 48 hours while minimized operational history is retained.",
          },
        }),
      });
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => [],
    });
  });

  render(
    <MemoryRouter initialEntries={["/admin"]}>
      <AppContent />
    </MemoryRouter>
  );

  // Initially renders login form
  expect(screen.getByText(/Fylshare Admin Console/i)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/Username/i), {
    target: { value: "admin_operator" },
  });
  fireEvent.change(screen.getByLabelText(/Password/i), {
    target: { value: "synthetic_pass" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Sign In/i }));

  // Wait for dashboard KPIs: 2 transfers vs 7 individual files
  await waitFor(() => {
    expect(screen.getByTestId("kpi-total-transfers")).toHaveTextContent("2");
  });
  expect(screen.getByTestId("kpi-total-files")).toHaveTextContent("7");
  expect(screen.getByText("Six File Package")).toBeInTheDocument();
  expect(screen.getByText("sender_visible@example.com")).toBeInTheDocument();
  expect(screen.getAllByText("Unknown").length).toBeGreaterThan(0);
});

test("6. RewardsInvite stays hidden when no campaign is active and renders dismissible offer when active", async () => {
  // Case A: No active campaign -> renders nothing (no fake prizes)
  global.fetch = jest.fn(() =>
    Promise.resolve({
      ok: true,
      json: async () => ({ active: false, campaign: null }),
    })
  );

  const { unmount } = render(
    <MemoryRouter>
      <RewardsInvite transfer={{ code: "123456", revokeToken: "tok_1234567890123456" }} />
    </MemoryRouter>
  );

  await waitFor(() => {
    expect(global.fetch).toHaveBeenCalled();
  });
  expect(screen.queryByText(/Optional: join Fylshare Rewards/i)).toBeNull();
  unmount();

  // Case B: Active funded campaign -> renders invitation with "Join rewards" and "Continue without joining"
  global.fetch = jest.fn(() =>
    Promise.resolve({
      ok: true,
      json: async () => ({
        active: true,
        campaign: {
          campaignId: "cmp_test_1",
          name: "UAE Activity Campaign",
          startAt: "2026-11-16T00:00:00.000Z",
          endAt: "2026-11-30T23:59:59.000Z",
          timezone: "Asia/Dubai",
          eligibleCountries: ["AE"],
          eligibilityRequirements: "UAE residents aged 18+.",
          marketplace: "amazon.ae",
          marketplaceLabel: "Amazon.ae (UAE)",
          currency: "AED",
          rewardValue: 50,
          prizeCount: 5,
          deliveryDeadline: "2026-12-07T00:00:00.000Z",
          scoringRules: {
            pointsPerTransfer: 1,
            pointsPerDelivery: 2,
            maxDeliveriesPerTransfer: 3,
            maxTransfersPerDay: 5,
          },
        },
      }),
    })
  );

  render(
    <MemoryRouter>
      <RewardsInvite transfer={{ code: "123456", revokeToken: "tok_1234567890123456" }} />
    </MemoryRouter>
  );

  await waitFor(() => {
    expect(screen.getByText(/Optional: join Fylshare Rewards/i)).toBeInTheDocument();
  });
  expect(screen.getByText(/Join rewards/i)).toBeInTheDocument();
  const dismissBtn = screen.getByRole("button", { name: /Continue without joining/i });
  expect(dismissBtn).toBeInTheDocument();

  // Clicking "Continue without joining" dismisses the card immediately
  fireEvent.click(dismissBtn);
  expect(screen.queryByText(/Optional: join Fylshare Rewards/i)).toBeNull();
});

test("7. Share Text sender toggle hides Rewards email, enforces 100 KB UTF-8 & consent, and reuses code/QR/revoke card", async () => {
  global.fetch = jest.fn((url) => {
    if (String(url).includes("/api/text-shares")) {
      return Promise.resolve({
        ok: true,
        status: 201,
        json: async () => ({
          message: "Text share created",
          type: "text",
          transferId: "tr_txt_ui_1",
          code: "654321",
          shareToken: "tok_text_share_1234567890",
          revokeToken: "rev_text_share_1234567890",
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
          status: "available",
          scanStatus: "passed",
          fileCount: 1,
          totalBytes: 24,
        }),
      });
    }
    return Promise.resolve({ ok: true, json: async () => ({ active: false }) });
  });

  render(
    <MemoryRouter initialEntries={["/"]}>
      <AppContent />
    </MemoryRouter>
  );

  // Files is default; simple optional Email ID field and "No files? Want to share text" quick prompt are visible
  const filesTab = screen.getByRole("tab", { name: /^Files$/i });
  const textTab = screen.getByRole("tab", { name: /^Text$/i });
  expect(filesTab).toHaveAttribute("aria-selected", "true");
  expect(screen.getByLabelText(/Email ID/i)).toBeInTheDocument();
  expect(screen.getByText(/No files\? Want to share text/i)).toBeInTheDocument();

  // Switch via the "Share Text (.txt)" button -> hides Email ID, shows textarea + warning hint
  fireEvent.click(screen.getByRole("button", { name: /Share Text \(\.txt\)/i }));
  expect(textTab).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByLabelText(/Email ID/i)).toBeNull();
  expect(
    screen.getByText(/Don't paste passwords, API keys or private keys\. Anyone with the code can read this\./i)
  ).toBeInTheDocument();

  const submitBtn = screen.getByRole("button", { name: /Share Text & Generate Code/i });
  expect(submitBtn).toBeDisabled();

  const textarea = screen.getByLabelText(/Paste or type text to share/i);
  const nameInput = screen.getByLabelText(/Transfer Name \/ Label/i);
  // Over 100 KB stays disabled even if consent & name are filled
  const consentCheckbox = screen.getByRole("checkbox");
  fireEvent.click(consentCheckbox);
  fireEvent.change(nameInput, { target: { value: "My Test Note" } });
  fireEvent.change(textarea, { target: { value: "a".repeat(100 * 1024 + 5) } });
  expect(submitBtn).toBeDisabled();

  // Valid non-empty text within 100 KB with blank name stays disabled; non-empty name enables submit
  fireEvent.change(textarea, { target: { value: "Hello shared note\tline2" } });
  fireEvent.change(nameInput, { target: { value: "" } });
  expect(submitBtn).toBeDisabled();
  fireEvent.change(nameInput, { target: { value: "My Test Note" } });
  expect(submitBtn).not.toBeDisabled();

  fireEvent.click(submitBtn);

  await waitFor(() => {
    expect(screen.getByText("Ready to share")).toBeInTheDocument();
  });
  expect(screen.getAllByText("654321").length).toBeGreaterThan(0);
  expect(screen.queryByText(/Revoke transfer & delete stored files/i)).toBeNull();
  expect(screen.queryByText(/Delete server files/i)).toBeNull();
  expect(screen.getByText(/Text \(\.txt\)/i)).toBeInTheDocument();
  // Rewards invitation is NOT rendered for text shares
  expect(screen.queryByText(/Optional: join Fylshare Rewards/i)).toBeNull();
});

test("8. Share Text recipient viewer renders XSS payloads safely as plain escaped text with Copy/Download/Wrap and sets noindex", async () => {
  const maliciousPayload =
    '<script>window.__xssFired=true;</script><img src=x onerror="window.__imgXss=true">\n' +
    "https://evil.example.com\n" +
    "مرحبا بالعالم 🚀\tindented";

  global.fetch = jest.fn((url) => {
    if (String(url).endsWith("/api/uploads/654321")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          transferId: "tr_txt_view_1",
          type: "text",
          name: "Security Check Note",
          status: "available",
          expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
          fileCount: 1,
          rawEndpoint: "/api/uploads/654321/raw",
          files: [{ index: 0, fileId: "f_1", name: "Security_Check_Note.txt", size: 120 }],
        }),
      });
    }
    if (String(url).endsWith("/api/uploads/654321/raw")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        text: async () => maliciousPayload,
      });
    }
    return Promise.resolve({ ok: true, json: async () => ({}) });
  });

  const { container } = render(
    <MemoryRouter initialEntries={["/search?code=654321"]}>
      <AppContent />
    </MemoryRouter>
  );

  await waitFor(() => {
    expect(screen.getByText(/Shared Text \(\.txt\)/i)).toBeInTheDocument();
  });

  // Robots noindex meta tag is set for /search
  const robotsMeta = document.querySelector("meta[name='robots']");
  expect(robotsMeta).not.toBeNull();
  expect(robotsMeta.getAttribute("content")).toBe("noindex, nofollow");

  // XSS never executes and no active <script>, <img>, or auto-linked <a> tags are created from text
  expect(window.__xssFired).toBeUndefined();
  expect(window.__imgXss).toBeUndefined();
  const preEl = container.querySelector("pre");
  expect(preEl).not.toBeNull();
  expect(preEl.getAttribute("dir")).toBe("auto");
  expect(preEl.textContent).toBe(maliciousPayload);
  expect(preEl.querySelector("script")).toBeNull();
  expect(preEl.querySelector("img")).toBeNull();
  expect(container.querySelector('a[href*="evil.example.com"]')).toBeNull();

  // Controls exist and Wrap toggle switches whitespace class
  expect(screen.getByRole("button", { name: /Copy to clipboard/i })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Download \.txt/i })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Report Abuse or Prohibited Content/i })).toBeInTheDocument();

  const wrapBtn = screen.getByRole("button", { name: /Wrap: On/i });
  expect(preEl.className).toContain("whitespace-pre-wrap");
  fireEvent.click(wrapBtn);
  expect(screen.getByRole("button", { name: /Wrap: Off/i })).toBeInTheDocument();
  expect(preEl.className).not.toContain("whitespace-pre-wrap");
});

test("9. Direct-to-Firebase Storage file upload uses /api/uploads/init -> signed PUT -> /api/uploads/complete without proxying file bytes", async () => {
  const OriginalXHR = window.XMLHttpRequest;
  const xhrCalls = [];

  class MockXHR {
    constructor() {
      this.upload = {};
      this.headers = {};
      this.status = 200;
      this.responseText = "{}";
    }
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(k, v) {
      this.headers[k] = v;
    }
    send(body) {
      xhrCalls.push({ method: this.method, url: this.url, headers: this.headers, body });
      if (this.upload.onprogress) {
        this.upload.onprogress({ lengthComputable: true, loaded: 10, total: 10 });
      }
      if (this.onload) this.onload();
    }
    abort() {
      if (this.onabort) this.onabort();
    }
  }
  window.XMLHttpRequest = MockXHR;

  try {
    global.fetch = jest.fn((url) => {
      if (String(url).includes("/api/uploads/init")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            mode: "direct_gcs",
            transferId: "tr_direct_ui_1",
            pendingUploadToken: "pending_tok_123",
            files: [
              {
                index: 0,
                fileId: "f_1",
                name: "report.pdf",
                size: 16,
                type: "application/pdf",
                storagePath: "uploads/tr_direct_ui_1/f_1.pdf",
                uploadUrl: "https://storage.googleapis.com/fileverse-krwk3.firebasestorage.app/signed-put",
              },
            ],
          }),
        });
      }
      if (String(url).includes("/api/uploads/complete")) {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({
            message: "Upload complete",
            type: "file",
            transferId: "tr_direct_ui_1",
            code: "778899",
            shareToken: "tok_direct_1234567890",
            revokeToken: "rev_direct_1234567890",
            fileCount: 1,
            totalBytes: 16,
            createdAt: new Date().toISOString(),
          }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({ active: false }) });
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppContent />
      </MemoryRouter>
    );

    const fileInput = screen.getByLabelText(/Select files to upload/i);
    const pdfFile = new File(["%PDF-1.7\n%%EOF"], "report.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });

    await waitFor(() => {
      expect(screen.getByText("report.pdf")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/Transfer Name \/ Label/i), {
      target: { value: "Q4 Direct Report" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /Upload & Generate Code/i }));

    await waitFor(() => {
      expect(screen.getByText("Ready to share")).toBeInTheDocument();
    });

    expect(xhrCalls.length).toBe(1);
    expect(xhrCalls[0].method).toBe("PUT");
    expect(xhrCalls[0].url).toBe(
      "https://storage.googleapis.com/fileverse-krwk3.firebasestorage.app/signed-put"
    );
    expect(screen.getAllByText("778899").length).toBeGreaterThan(0);
    // Simple 1-line optional post-upload email save appears without OTP or page redirects
    expect(screen.getByRole("button", { name: /Save Email/i })).toBeInTheDocument();
    expect(screen.queryByText(/Open full Rewards page/i)).toBeNull();
  } finally {
    window.XMLHttpRequest = OriginalXHR;
  }
});

test("10. Monetag ad loader serves 50% of sessions during 24h reduction window and resumes 100% after", () => {
  const duringWindow = AD_REDUCTION_END_MS - 3600 * 1000;
  const afterWindow = AD_REDUCTION_END_MS + 1000;

  // Cohort "off" stays off during window across reloads
  sessionStorage.clear();
  expect(shouldLoadMonetagForSession({ nowMs: duringWindow, randomFn: () => 0.75 })).toBe(false);
  expect(shouldLoadMonetagForSession({ nowMs: duringWindow, randomFn: () => 0.1 })).toBe(false);

  // After 24h window ends, automatically resumes to 100% even for previously "off" sessions
  expect(shouldLoadMonetagForSession({ nowMs: afterWindow, randomFn: () => 0.99 })).toBe(true);

  // Fresh session < 0.5 activates and stays "on"
  sessionStorage.clear();
  expect(shouldLoadMonetagForSession({ nowMs: duringWindow, randomFn: () => 0.25 })).toBe(true);
  expect(shouldLoadMonetagForSession({ nowMs: duringWindow, randomFn: () => 0.99 })).toBe(true);
});

test("11. Workspace Box supports Text (.txt) notes and opens them in a safe escaped plain-text viewer", async () => {
  const payload = '<script>window.__wsXss=true;</script>\nLine 2\tمرحبا';
  const savedFile = {
    fileId: "wt_1",
    code: "112233",
    name: "Snippet.txt",
    extension: ".txt",
    size: 62,
  };

  global.fetch = jest.fn((url, options = {}) => {
    const u = String(url);
    if (u.endsWith("/api/box/login")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ boxName: "TeamBox", token: "ws_tok_1", files: [] }),
      });
    }
    if (u.endsWith("/api/workspaces/text") && options.method === "POST") {
      return Promise.resolve({
        ok: true,
        status: 201,
        json: async () => ({ ok: true, file: savedFile, files: [savedFile] }),
      });
    }
    if (u.endsWith("/api/workspaces/TeamBox/files/112233/raw")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        text: async () => payload,
      });
    }
    if (u.endsWith("/api/workspaces/TeamBox")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ boxName: "TeamBox", files: [] }),
      });
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
  });

  render(
    <MemoryRouter initialEntries={["/workspace"]}>
      <AppContent />
    </MemoryRouter>
  );

  fireEvent.change(screen.getByLabelText(/Box Name/i), { target: { value: "TeamBox" } });
  fireEvent.change(screen.getByLabelText(/Security PIN/i), { target: { value: "1234" } });
  fireEvent.click(screen.getByRole("button", { name: /Unlock Workspace Box/i }));

  await waitFor(() => {
    expect(screen.getByRole("tab", { name: /^Text$/i })).toBeInTheDocument();
  });

  fireEvent.click(screen.getByRole("tab", { name: /^Text$/i }));
  fireEvent.change(screen.getByLabelText(/Note Name/i), { target: { value: "Snippet" } });
  fireEvent.change(screen.getByLabelText(/Paste or type text/i), {
    target: { value: payload },
  });
  fireEvent.click(screen.getByRole("button", { name: /Save Text \(\.txt\) to Box/i }));

  await waitFor(() => {
    expect(screen.getByText("Stored Files (1)")).toBeInTheDocument();
  });
  expect(screen.getByText("Snippet.txt")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /View/i }));

  const dialog = await screen.findByRole("dialog");
  expect(window.__wsXss).toBeUndefined();
  expect(dialog.querySelectorAll("script")).toHaveLength(0);
  const pre = dialog.querySelector('pre[dir="auto"]');
  expect(pre).not.toBeNull();
  expect(pre.textContent).toBe(payload);
  expect(screen.getByRole("button", { name: /^Copy$/i })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Download \.txt/i })).toBeInTheDocument();

  const wrapBtn = screen.getByRole("button", { name: /Wrap: On/i });
  fireEvent.click(wrapBtn);
  expect(screen.getByRole("button", { name: /Wrap: Off/i })).toBeInTheDocument();
});

test("12. Workspace Box Files tab requires File Name / Label and shows it cleanly in Stored Files", async () => {
  const OriginalXHR = window.XMLHttpRequest;
  const xhrRequests = [];
  const uploadedEntry = {
    fileId: "wf_1",
    code: "445566",
    name: "scan_01.pdf",
    label: "Passport Front",
    extension: ".pdf",
    size: 16,
  };

  class MockWorkspaceXHR {
    constructor() {
      this.headers = {};
      this.upload = {};
      this.status = 200;
      this.responseText = JSON.stringify({
        message: "Files added to workspace",
        files: [uploadedEntry],
      });
    }
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(k, v) {
      this.headers[k] = v;
    }
    send(body) {
      xhrRequests.push({ method: this.method, url: this.url, headers: this.headers, body });
      if (this.upload.onprogress) {
        this.upload.onprogress({ lengthComputable: true, loaded: 16, total: 16 });
      }
      if (this.onload) this.onload();
    }
  }
  window.XMLHttpRequest = MockWorkspaceXHR;

  try {
    global.fetch = jest.fn((url) => {
      if (String(url).endsWith("/api/box/login")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ boxName: "TeamBox", token: "ws_tok_files", files: [] }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ files: [] }) });
    });

    render(
      <MemoryRouter initialEntries={["/workspace"]}>
        <AppContent />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText(/Box Name/i), { target: { value: "TeamBox" } });
    fireEvent.change(screen.getByLabelText(/Security PIN/i), { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: /Unlock Workspace Box/i }));

    const labelInput = await screen.findByLabelText(/File Name \/ Label/i);
    expect(labelInput).toBeInTheDocument();

    const fileInput = screen.getByLabelText(/Upload files to workspace/i);
    const pdfFile = new File(["%PDF-1.7\n%%EOF"], "scan_01.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });

    const uploadBtn = await screen.findByRole("button", { name: /Upload to Box/i });
    expect(uploadBtn).toBeDisabled();

    fireEvent.change(labelInput, { target: { value: "Passport Front" } });
    expect(uploadBtn).not.toBeDisabled();
    fireEvent.click(uploadBtn);

    await waitFor(() => {
      expect(screen.getByText("Stored Files (1)")).toBeInTheDocument();
    });
    expect(screen.getByText("Passport Front")).toBeInTheDocument();
    expect(screen.getByText(/scan_01\.pdf ·/i)).toBeInTheDocument();
    expect(xhrRequests).toHaveLength(1);
    expect(xhrRequests[0].body.get("label")).toBe("Passport Front");
  } finally {
    window.XMLHttpRequest = OriginalXHR;
  }
});

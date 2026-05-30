import powerbi from "powerbi-visuals-api";
import VisualConstructorOptions = powerbi.extensibility.visual.VisualConstructorOptions;
import VisualUpdateOptions = powerbi.extensibility.visual.VisualUpdateOptions;
import IVisual = powerbi.extensibility.visual.IVisual;
import DataView = powerbi.DataView;
import IVisualHost = powerbi.extensibility.visual.IVisualHost;

declare const L: any;

// ── Types ────────────────────────────────────────────────────────────────────

interface DeliveryRecord {
    vehicleId: string;
    vehicleType: string;   // "airway" | "roadway" | "waterway"
    status: string;
    fromLat: number;
    fromLng: number;
    toLat: number;
    toLng: number;
    currentLat: number;
    currentLng: number;
}

interface Point2D { x: number; y: number; }
interface BezierResult { x: number; y: number; angle: number; }
interface ArcResult { cx: number; cy: number; }

// ── Colour palette ───────────────────────────────────────────────────────────
// Color is driven entirely by STATUS so every vehicle type that is "In Transit"
// shows the same blue, "Completed" shows green, and "Pending" shows orange —
// exactly matching the legend status dots.

function getVehicleColour(type: string, status: string): string {
    var s = (status || "").toLowerCase().trim();
    if (s === "delivered" || s === "completed") { return "#00bb55"; }  // green
    if (s === "pending") { return "#ff8800"; }  // orange
    return "#0066ff";   // In Transit → blue (same for airway, roadway, waterway)
}

// ── SVG vehicle icons ────────────────────────────────────────────────────────

function getVehicleSVG(type: string, colour: string, size: number): string {
    var t = (type || "").toLowerCase().trim();
    var s = size.toString();

    if (t === "roadway") {
        return "<svg width='" + s + "' height='" + s + "' viewBox='0 0 40 28' xmlns='http://www.w3.org/2000/svg'>" +
            "<rect x='2' y='8' width='24' height='13' rx='2' fill='" + colour + "'/>" +
            "<rect x='26' y='12' width='11' height='9' rx='1.5' fill='" + colour + "'/>" +
            "<rect x='26' y='12' width='11' height='6' rx='1' fill='" + colour + "' opacity='0.7'/>" +
            "<circle cx='9' cy='23' r='3.5' fill='#fff' stroke='" + colour + "' stroke-width='1.5'/>" +
            "<circle cx='31' cy='23' r='3.5' fill='#fff' stroke='" + colour + "' stroke-width='1.5'/>" +
            "<rect x='2' y='8' width='10' height='7' rx='1' fill='rgba(255,255,255,0.25)'/>" +
            "</svg>";
    }
    if (t === "waterway") {
        return "<svg width='" + s + "' height='" + s + "' viewBox='0 0 40 28' xmlns='http://www.w3.org/2000/svg'>" +
            "<path d='M4 14 L6 22 Q20 26 34 22 L36 14 Z' fill='" + colour + "'/>" +
            "<rect x='14' y='6' width='12' height='9' rx='1.5' fill='" + colour + "' opacity='0.85'/>" +
            "<rect x='18' y='2' width='4' height='6' rx='1' fill='" + colour + "'/>" +
            "<path d='M2 24 Q10 27 20 25 Q30 27 38 24' stroke='rgba(0,180,220,0.5)' stroke-width='2' fill='none'/>" +
            "</svg>";
    }
    // Airway default
    return "<svg width='" + s + "' height='" + s + "' viewBox='0 0 32 32' xmlns='http://www.w3.org/2000/svg'>" +
        "<g transform='rotate(-45,16,16)'>" +
        "<path d='M16 2 L20 14 L30 14 L22 20 L25 30 L16 24 L7 30 L10 20 L2 14 L12 14 Z'" +
        " fill='" + colour + "' stroke='rgba(0,0,0,0.15)' stroke-width='1'/>" +
        "</g></svg>";
}

// ── Geometry helpers ─────────────────────────────────────────────────────────

function calcBezierPoint(
    t: number,
    x1: number, y1: number,
    cx: number, cy: number,
    x2: number, y2: number
): BezierResult {
    var mt = 1 - t;
    var x = mt * mt * x1 + 2 * mt * t * cx + t * t * x2;
    var y = mt * mt * y1 + 2 * mt * t * cy + t * t * y2;
    var dx = 2 * mt * (cx - x1) + 2 * t * (x2 - cx);
    var dy = 2 * mt * (cy - y1) + 2 * t * (y2 - cy);
    return { x: x, y: y, angle: Math.atan2(dy, dx) * (180 / Math.PI) };
}

function calcArcControl(
    x1: number, y1: number,
    x2: number, y2: number,
    curvature: number
): ArcResult {
    var mx = (x1 + x2) / 2;
    var my = (y1 + y2) / 2;
    var dx = x2 - x1;
    var dy = y2 - y1;
    return { cx: mx - dy * curvature, cy: my + dx * curvature };
}

// ── Geographic progress helper ────────────────────────────────────────────────
// Returns t ∈ [0,1] representing how far along the from→to great-circle route
// the vehicle currently is.  Pure Euclidean distance in lat/lng space is
// sufficient here because we only need a ratio (distortions cancel out).
function geographicProgressT(
    fromLat: number, fromLng: number,
    toLat: number, toLng: number,
    curLat: number, curLng: number
): number {
    var dTotalLat = toLat - fromLat;
    var dTotalLng = toLng - fromLng;
    var totalSq = dTotalLat * dTotalLat + dTotalLng * dTotalLng;
    if (totalSq === 0) { return 0.5; }
    // Project current position onto the from→to vector
    var dCurLat = curLat - fromLat;
    var dCurLng = curLng - fromLng;
    var t = (dCurLat * dTotalLat + dCurLng * dTotalLng) / totalSq;
    // Clamp to [0.01, 0.99] so the icon never sits exactly on an endpoint
    return Math.max(0.01, Math.min(0.99, t));
}

// ── Coordinate validation ────────────────────────────────────────────────────

function isValidLat(v: number): boolean {
    return typeof v === "number" && isFinite(v) && v >= -90 && v <= 90;
}
function isValidLng(v: number): boolean {
    return typeof v === "number" && isFinite(v) && v >= -180 && v <= 180;
}
function hasValidRouteCoords(r: DeliveryRecord): boolean {
    return isValidLat(r.fromLat) && isValidLng(r.fromLng) &&
        isValidLat(r.toLat) && isValidLng(r.toLng) &&
        !(r.fromLat === 0 && r.fromLng === 0) &&
        !(r.toLat === 0 && r.toLng === 0);
}
function hasValidCurrentCoords(r: DeliveryRecord): boolean {
    return isValidLat(r.currentLat) && isValidLng(r.currentLng) &&
        !(r.currentLat === 0 && r.currentLng === 0);
}

// ── Minimum fields guard (table mapping) ─────────────────────────────────────

function hasMinimumFieldsMapped(dataView: DataView): boolean {
    if (!dataView || !dataView.table || !dataView.table.columns) { return false; }
    var cols = dataView.table.columns;
    var found = { fromLat: false, fromLng: false, toLat: false, toLng: false };
    for (var i = 0; i < cols.length; i++) {
        var roles = cols[i].roles || {};
        if (roles["fromLat"]) { found.fromLat = true; }
        if (roles["fromLng"]) { found.fromLng = true; }
        if (roles["toLat"]) { found.toLat = true; }
        if (roles["toLng"]) { found.toLng = true; }
    }
    return found.fromLat && found.fromLng && found.toLat && found.toLng;
}

// ── Normalisers ──────────────────────────────────────────────────────────────

function normalizeVehicleType(raw: string): string {
    var t = (raw || "").toLowerCase().trim();
    if (!t) { return "roadway"; }

    // Airway: substring match handles "airway", "airways", "air cargo",
    // "airplane", "aircraft", "air freight", "aviation", "drone", etc.
    var airKeys = ["air", "plane", "drone", "aviation", "flight",
        "aircraft", "helicopter"];
    for (var ai = 0; ai < airKeys.length; ai++) {
        if (t.indexOf(airKeys[ai]) !== -1) { return "airway"; }
    }

    // Waterway: covers "waterway", "waterways", "ship", "sea freight",
    // "ocean", "boat", "ferry", "vessel", "barge", "marine", etc.
    var waterKeys = ["water", "ship", "sea", "ocean", "boat", "ferry",
        "vessel", "barge", "marine", "maritime", "port"];
    for (var wi = 0; wi < waterKeys.length; wi++) {
        if (t.indexOf(waterKeys[wi]) !== -1) { return "waterway"; }
    }

    // Default: roadway (covers "road", "truck", "van", "car", "ground", etc.)
    return "roadway";
}

function normalizeStatus(raw: string): string {
    var s = (raw || "").toLowerCase().trim();
    if (s === "delivered" || s === "completed" || s === "complete" || s === "done") {
        return "Completed";
    }
    if (s === "pending" || s === "waiting" || s === "scheduled") {
        return "Pending";
    }
    return "In Transit";
}

// ── Utility ──────────────────────────────────────────────────────────────────

function loadScript(src: string, cb: () => void): void {
    if (document.querySelector("script[src='" + src + "']")) { cb(); return; }
    var s = document.createElement("script");
    s.src = src;
    s.onload = cb;
    document.head.appendChild(s);
}
function loadCSS(href: string): void {
    if (document.querySelector("link[href='" + href + "']")) { return; }
    var l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = href;
    document.head.appendChild(l);
}
function drawRoundedRect(
    ctx: CanvasRenderingContext2D,
    x: number, y: number, w: number, h: number, r: number
): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

// ── Visual class ─────────────────────────────────────────────────────────────

export class Visual implements IVisual {
    private host: IVisualHost;
    private root: HTMLElement;
    private mapDiv: HTMLDivElement;
    private canvas!: HTMLCanvasElement;
    private ctx!: CanvasRenderingContext2D;
    private tooltip!: HTMLElement;
    private emptyState!: HTMLElement;
    private map: any;
    private mapReady: boolean;
    private deliveries: DeliveryRecord[];
    private animFrame: number;
    private tick: number;
    private width: number;
    private height: number;
    // Cache of fully-loaded SVG Image objects keyed by "type|colour|size"
    private imgCache: { [key: string]: HTMLImageElement } = {};

    constructor(options: VisualConstructorOptions) {
        this.host = options.host;
        this.map = null;
        this.mapReady = false;
        this.deliveries = [];
        this.animFrame = 0;
        this.tick = 0;
        this.width = 0;
        this.height = 0;

        this.root = document.createElement("div");
        this.root.style.cssText =
            "width:100%;height:100%;position:relative;overflow:hidden;" +
            "font-family:Segoe UI,Arial,sans-serif;";
        options.element.appendChild(this.root);

        this.mapDiv = document.createElement("div");
        this.mapDiv.id = "dtmap" + Date.now();
        this.mapDiv.style.cssText =
            "position:absolute;top:0;left:0;right:0;bottom:0;width:100%;height:100%;z-index:0;";
        this.root.appendChild(this.mapDiv);

        this.canvas = document.createElement("canvas");
        this.canvas.style.cssText =
            // pointer-events:none lets ALL mouse events (scroll-wheel zoom,
            // click-drag pan, double-click zoom) pass through to the Leaflet
            // map below. Tooltip hover is handled on mapDiv instead.
            "position:absolute;top:0;left:0;width:100%;height:100%;z-index:5;pointer-events:none;";
        this.root.appendChild(this.canvas);
        this.ctx = this.canvas.getContext("2d") as CanvasRenderingContext2D;

        this.buildHUD();
        this.buildZoomControls();
        this.buildLegend();
        this.buildEmptyState();

        this.tooltip = document.createElement("div");
        this.tooltip.style.cssText =
            "position:absolute;background:rgba(255,255,255,0.97);" +
            "border:1px solid rgba(0,80,200,0.18);border-radius:10px;" +
            "padding:10px 14px;color:#1a2a4a;font-size:10.5px;line-height:1.8;" +
            "pointer-events:none;z-index:30;display:none;" +
            "box-shadow:0 6px 24px rgba(0,80,200,0.14);min-width:200px;";
        this.root.appendChild(this.tooltip);

        var self = this;
        // Attach hover listeners to mapDiv (sits below the canvas but still
        // receives events because canvas is pointer-events:none).
        this.mapDiv.addEventListener("mousemove", function (e: MouseEvent) { self.onHover(e); });
        this.mapDiv.addEventListener("mouseleave", function () { self.tooltip.style.display = "none"; });

        var ro = new ResizeObserver(function () { self.onResize(); });
        ro.observe(this.root);
        this.onResize();
        this.bootLeaflet();
    }

    // ── Empty state ───────────────────────────────────────────────────────────

    private buildEmptyState(): void {
        this.emptyState = document.createElement("div");
        this.emptyState.style.cssText =
            "position:absolute;top:0;left:0;right:0;bottom:0;" +
            "display:flex;flex-direction:column;align-items:center;justify-content:center;" +
            "z-index:40;background:rgba(245,248,255,0.93);";

        var icon = document.createElement("div");
        icon.style.cssText = "font-size:42px;margin-bottom:14px;opacity:0.5;";
        icon.textContent = "🗺️";

        var title = document.createElement("div");
        title.style.cssText =
            "font-size:15px;font-weight:700;color:#1a2a4a;margin-bottom:10px;letter-spacing:0.5px;";
        title.textContent = "No route data mapped yet";

        var sub = document.createElement("div");
        sub.style.cssText =
            "font-size:11px;color:#5a6a8a;line-height:1.9;text-align:center;max-width:360px;";
        sub.innerHTML =
            "<b style='color:#1a2a4a;'>Required fields</b><br>" +
            "📍 <b>From Latitude</b> &amp; <b>From Longitude</b><br>" +
            "📍 <b>To Latitude</b> &amp; <b>To Longitude</b><br><br>" +
            "<b style='color:#1a2a4a;'>Optional fields</b><br>" +
            "🚗 <b>Vehicle Type</b>&nbsp;&nbsp;(airway / roadway / waterway)<br>" +
            "🪪 <b>Vehicle ID</b><br>" +
            "📶 <b>Status</b>&nbsp;&nbsp;(In Transit / Completed / Pending)<br>" +
            "📡 <b>Current Latitude</b> &amp; <b>Current Longitude</b>";

        this.emptyState.appendChild(icon);
        this.emptyState.appendChild(title);
        this.emptyState.appendChild(sub);
        this.root.appendChild(this.emptyState);
        this.emptyState.style.display = "flex";
    }

    private showEmptyState(show: boolean): void {
        this.emptyState.style.display = show ? "flex" : "none";
    }

    // ── HUD ───────────────────────────────────────────────────────────────────

    private buildHUD(): void {
        var hud = document.createElement("div");
        hud.style.cssText =
            "position:absolute;top:0;left:0;right:0;padding:7px 14px;" +
            "background:rgba(255,255,255,0.94);color:#1a2a4a;" +
            "font-size:11px;font-weight:600;letter-spacing:1.5px;text-transform:uppercase;" +
            "display:flex;justify-content:space-between;align-items:center;z-index:20;" +
            "border-bottom:2px solid rgba(0,80,200,0.15);box-shadow:0 2px 12px rgba(0,0,0,0.10);";

        var titleEl = document.createElement("span");
        titleEl.textContent = "📦 Delivery Tracker";
        hud.appendChild(titleEl);

        var stats = document.createElement("span");
        stats.id = "dt_hudStats";
        stats.style.cssText = "color:#666;font-size:9.5px;font-weight:500;letter-spacing:1.5px;";
        stats.textContent = "—";
        hud.appendChild(stats);
        this.root.appendChild(hud);
    }

    // ── Zoom controls ─────────────────────────────────────────────────────────

    private buildZoomControls(): void {
        var self = this;
        var wrap = document.createElement("div");
        wrap.style.cssText =
            "position:absolute;top:44px;right:12px;z-index:25;" +
            "display:flex;flex-direction:column;gap:2px;" +
            "box-shadow:0 2px 10px rgba(0,0,0,0.15);border-radius:8px;overflow:hidden;";

        function makeBtn(html: string, tip: string, fn: () => void): HTMLButtonElement {
            var b = document.createElement("button");
            b.innerHTML = html; b.title = tip;
            b.style.cssText =
                "width:32px;height:32px;border:none;background:rgba(255,255,255,0.96);color:#1a2a4a;" +
                "font-size:17px;font-weight:700;cursor:pointer;" +
                "display:flex;align-items:center;justify-content:center;" +
                "line-height:1;transition:background 0.15s,color 0.15s;" +
                "user-select:none;outline:none;border-bottom:1px solid rgba(0,0,0,0.08);";
            b.addEventListener("mouseenter", function () { b.style.background = "#0066ff"; b.style.color = "#fff"; });
            b.addEventListener("mouseleave", function () { b.style.background = "rgba(255,255,255,0.96)"; b.style.color = "#1a2a4a"; });
            b.addEventListener("click", function (e: MouseEvent) { e.stopPropagation(); fn(); });
            return b;
        }

        var zIn = makeBtn("+", "Zoom In", function () { if (self.map) { self.map.zoomIn(); } });
        var zOut = makeBtn("&#8722;", "Zoom Out", function () { if (self.map) { self.map.zoomOut(); } });
        var fit = makeBtn("&#x229C;", "Fit all deliveries", function () { self.fitMap(); });
        fit.style.borderBottom = "none";
        fit.style.fontSize = "12px";

        wrap.appendChild(zIn); wrap.appendChild(zOut); wrap.appendChild(fit);
        this.root.appendChild(wrap);
    }

    // ── Legend ────────────────────────────────────────────────────────────────

    private buildLegend(): void {
        var legend = document.createElement("div");
        legend.style.cssText =
            "position:absolute;bottom:10px;left:12px;z-index:20;" +
            "display:flex;flex-direction:column;gap:4px;" +
            "background:rgba(255,255,255,0.93);border-radius:10px;padding:8px 13px;" +
            "box-shadow:0 2px 8px rgba(0,0,0,0.10);border:1px solid rgba(0,0,0,0.06);";

        var addHeader = function (text: string): void {
            var h = document.createElement("div");
            h.style.cssText =
                "font-size:8px;font-weight:700;letter-spacing:1.5px;" +
                "text-transform:uppercase;color:#999;margin-bottom:2px;";
            h.textContent = text;
            legend.appendChild(h);
        };

        // Vehicle type rows
        addHeader("Vehicle Type");
        var typeRows: Array<[string, string, string]> = [
            ["Airway", "airway", "#5c6bc0"],
            ["Roadway", "roadway", "#5c6bc0"],
            ["Waterway", "waterway", "#5c6bc0"]
        ];
        for (var ti = 0; ti < typeRows.length; ti++) {
            var tr = typeRows[ti];
            var row = document.createElement("div");
            row.style.cssText =
                "display:flex;align-items:center;gap:6px;" +
                "font-size:9px;font-weight:600;letter-spacing:0.8px;color:#333;";
            var iconW = document.createElement("span");
            iconW.innerHTML = getVehicleSVG(tr[1], tr[2], 20);
            iconW.style.display = "flex";
            var lbl = document.createElement("span");
            lbl.textContent = tr[0].toUpperCase();
            row.appendChild(iconW); row.appendChild(lbl);
            legend.appendChild(row);
        }

        var sep = document.createElement("div");
        sep.style.cssText = "border-top:1px solid rgba(0,0,0,0.08);margin:4px 0;";
        legend.appendChild(sep);

        // Status rows
        addHeader("Status");
        var statRows: Array<[string, string]> = [
            ["In Transit", "#0066ff"],
            ["Completed", "#00bb55"],
            ["Pending", "#ff8800"]
        ];
        for (var si = 0; si < statRows.length; si++) {
            var sr = statRows[si];
            var srow = document.createElement("div");
            srow.style.cssText =
                "display:flex;align-items:center;gap:6px;" +
                "font-size:9px;font-weight:600;letter-spacing:0.8px;color:#333;";
            var dot = document.createElement("span");
            dot.style.cssText =
                "width:9px;height:9px;border-radius:50%;display:inline-block;" +
                "background:" + sr[1] + ";box-shadow:0 0 5px " + sr[1] + ";";
            var slbl = document.createElement("span");
            slbl.textContent = sr[0].toUpperCase();
            srow.appendChild(dot); srow.appendChild(slbl);
            legend.appendChild(srow);
        }

        this.root.appendChild(legend);
    }

    // ── Leaflet ───────────────────────────────────────────────────────────────

    private bootLeaflet(): void {
        var self = this;
        loadCSS("https://unpkg.com/leaflet@1.9.4/dist/leaflet.css");
        loadScript("https://unpkg.com/leaflet@1.9.4/dist/leaflet.js", function () {
            self.map = L.map(self.mapDiv, {
                zoomControl: false,
                attributionControl: true,
                scrollWheelZoom: true,
                // Prevent zooming out past the full-world view (zoom 2)
                minZoom: 2,
                // Lock panning to world edges so the map never repeats horizontally
                maxBounds: [[-90, -180], [90, 180]],
                maxBoundsViscosity: 1.0      // hard boundary — no elastic bounce
            }).setView([20, 0], 2);

            L.tileLayer(
                "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png",
                { attribution: "\u00a9 CARTO | \u00a9 OpenStreetMap contributors", subdomains: "abcd", maxZoom: 19 }
            ).addTo(self.map);

            var rd = function () { self.drawOverlay(); };
            self.map.on("move", rd); self.map.on("zoom", rd);
            self.map.on("viewreset", rd); self.map.on("moveend", rd); self.map.on("zoomend", rd);

            self.mapReady = true;
            if (self.deliveries.length > 0) { self.fitMap(); self.startLoop(); }
        });
    }

    // ── Resize ────────────────────────────────────────────────────────────────

    private onResize(): void {
        this.width = this.root.clientWidth || 600;
        this.height = this.root.clientHeight || 400;
        this.canvas.width = this.width;
        this.canvas.height = this.height;
        if (this.map) { this.map.invalidateSize(); }
    }

    // ── Update ────────────────────────────────────────────────────────────────

    public update(options: VisualUpdateOptions): void {
        var dv: DataView | null = null;
        if (options.dataViews && options.dataViews.length > 0) { dv = options.dataViews[0]; }

        if (!dv || !hasMinimumFieldsMapped(dv)) {
            if (this.animFrame) { cancelAnimationFrame(this.animFrame); this.animFrame = 0; }
            this.deliveries = [];
            if (this.ctx) { this.ctx.clearRect(0, 0, this.width, this.height); }
            this.refreshHUD();
            this.showEmptyState(true);
            return;
        }

        var parsed = this.parseDataView(dv);
        if (parsed.length === 0) {
            if (this.animFrame) { cancelAnimationFrame(this.animFrame); this.animFrame = 0; }
            this.deliveries = [];
            if (this.ctx) { this.ctx.clearRect(0, 0, this.width, this.height); }
            this.refreshHUD();
            this.showEmptyState(true);
            return;
        }

        this.deliveries = parsed;
        this.showEmptyState(false);
        this.refreshHUD();
        if (this.mapReady) { this.fitMap(); this.startLoop(); }
    }

    // ── Parse dataView.table ──────────────────────────────────────────────────

    private parseDataView(dataView: DataView): DeliveryRecord[] {
        if (!dataView || !dataView.table) { return []; }
        var table = dataView.table;
        if (!table.columns || !table.rows) { return []; }

        var cols = table.columns;
        var rows = table.rows;
        // Map each role name to its column index
        var roleIndex: { [role: string]: number } = {};

        for (var ci = 0; ci < cols.length; ci++) {
            var roles = cols[ci].roles || {};
            if (roles["vehicleId"]) { roleIndex["vehicleId"] = ci; }
            if (roles["vehicleType"]) { roleIndex["vehicleType"] = ci; }
            if (roles["status"]) { roleIndex["status"] = ci; }
            if (roles["fromLat"]) { roleIndex["fromLat"] = ci; }
            if (roles["fromLng"]) { roleIndex["fromLng"] = ci; }
            if (roles["toLat"]) { roleIndex["toLat"] = ci; }
            if (roles["toLng"]) { roleIndex["toLng"] = ci; }
            if (roles["currentLat"]) { roleIndex["currentLat"] = ci; }
            if (roles["currentLng"]) { roleIndex["currentLng"] = ci; }
        }

        var result: DeliveryRecord[] = [];

        for (var ri = 0; ri < rows.length; ri++) {
            var row = rows[ri];

            var str = function (role: string, def: string): string {
                var idx = roleIndex[role];
                if (idx === undefined || row[idx] == null) { return def; }
                return String(row[idx]);
            };
            var num = function (role: string): number {
                var idx = roleIndex[role];
                if (idx === undefined || row[idx] == null) { return NaN; }
                var n = Number(row[idx]);
                return isFinite(n) ? n : NaN;
            };

            var rec: DeliveryRecord = {
                vehicleId: str("vehicleId", "V" + (ri + 1)),
                vehicleType: normalizeVehicleType(str("vehicleType", "roadway")),
                status: normalizeStatus(str("status", "In Transit")),
                fromLat: num("fromLat"),
                fromLng: num("fromLng"),
                toLat: num("toLat"),
                toLng: num("toLng"),
                currentLat: num("currentLat"),
                currentLng: num("currentLng")
            };

            if (!hasValidRouteCoords(rec)) { continue; }
            result.push(rec);
        }

        return result;
    }

    // ── Map fit ───────────────────────────────────────────────────────────────

    private fitMap(): void {
        if (!this.map || this.deliveries.length === 0) { return; }
        var minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
        for (var i = 0; i < this.deliveries.length; i++) {
            var d = this.deliveries[i];
            var lats = [d.fromLat, d.toLat];
            var lngs = [d.fromLng, d.toLng];
            if (hasValidCurrentCoords(d)) { lats.push(d.currentLat); lngs.push(d.currentLng); }
            for (var j = 0; j < lats.length; j++) {
                if (lats[j] < minLat) { minLat = lats[j]; }
                if (lats[j] > maxLat) { maxLat = lats[j]; }
                if (lngs[j] < minLng) { minLng = lngs[j]; }
                if (lngs[j] > maxLng) { maxLng = lngs[j]; }
            }
        }
        this.map.fitBounds([[minLat, minLng], [maxLat, maxLng]], { padding: [55, 55] });
    }

    // ── Animation loop ────────────────────────────────────────────────────────

    private startLoop(): void {
        if (this.animFrame) { cancelAnimationFrame(this.animFrame); }
        var self = this;
        var loop = function () { self.tick++; self.drawOverlay(); self.animFrame = requestAnimationFrame(loop); };
        this.animFrame = requestAnimationFrame(loop);
    }

    private toCanvas(lat: number, lng: number): Point2D {
        if (!this.map) { return { x: 0, y: 0 }; }
        var pt = this.map.latLngToContainerPoint(L.latLng(lat, lng));
        return { x: pt.x, y: pt.y };
    }

    // ── Draw overlay ──────────────────────────────────────────────────────────

    private drawOverlay(): void {
        if (!this.mapReady || !this.ctx) { return; }
        this.ctx.clearRect(0, 0, this.width, this.height);

        for (var i = 0; i < this.deliveries.length; i++) {
            var d = this.deliveries[i];
            var col = getVehicleColour(d.vehicleType, d.status);
            var from = this.toCanvas(d.fromLat, d.fromLng);
            var to = this.toCanvas(d.toLat, d.toLng);
            var vt = (d.vehicleType || "").toLowerCase().trim();
            var cf = (vt === "airway") ? 0.28 : (vt === "waterway") ? 0.06 : 0.03;
            var arc = calcArcControl(from.x, from.y, to.x, to.y, cf);
            var st = (d.status || "").toLowerCase().trim();
            var isCompleted = (st === "completed" || st === "delivered");

            // ── Compute t: how far along the Bézier the vehicle sits ────────
            // Geographic progress ratio → icon is ALWAYS on the visible curve.
            // Completed deliveries use t=1 so the full line draws solid.
            var tProgress: number;
            if (isCompleted) {
                tProgress = 1.0;
            } else if (hasValidCurrentCoords(d)) {
                tProgress = geographicProgressT(
                    d.fromLat, d.fromLng,
                    d.toLat, d.toLng,
                    d.currentLat, d.currentLng
                );
            } else {
                tProgress = 0.5;   // no telemetry → place at midpoint
            }

            this.renderRoute(this.ctx, from, to, arc, col, d.status, vt, tProgress);
            this.renderRouteArrows(this.ctx, from, arc, to, col);
            // Completed deliveries have reached their destination — no moving icon.
            if (!isCompleted) {
                this.renderVehicle(this.ctx, from, to, arc, col, tProgress, d.vehicleType, d.vehicleId, i);
            }
            this.renderEndpoints(this.ctx, from, to, col, d.status);
        }
    }

    // ── Route ─────────────────────────────────────────────────────────────────
    // Each vehicle type gets a distinct line style so the mode is unmistakable:
    //   Airway   → smooth curved arc (high curvature)
    //   Roadway  → straight/low-curve, dash pattern [12,5] (road segments)
    //   Waterway → gentle curve, wave-like dash [4,4] (sea/river feel)

    private renderRoute(
        ctx: CanvasRenderingContext2D,
        from: Point2D, to: Point2D, arc: ArcResult,
        col: string, status: string, vehicleType: string,
        tProgress: number
    ): void {
        var isPending = (status || "").toLowerCase().trim() === "pending";
        var vt = (vehicleType || "").toLowerCase().trim();
        var STEPS = 80;

        // Ghost track (always visible, shows full route as faint background)
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.quadraticCurveTo(arc.cx, arc.cy, to.x, to.y);
        ctx.strokeStyle = col + "20";
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 5]);
        ctx.stroke();
        ctx.restore();

        if (isPending) { return; }

        // ── Helpers for line style by vehicle type ───────────────────────────
        var applyLineStyle = function (solid: boolean): void {
            if (vt === "roadway") {
                ctx.lineWidth = 2.5;
                ctx.shadowBlur = 4;
                ctx.setLineDash(solid ? [] : [6, 7]);
            } else if (vt === "waterway") {
                ctx.lineWidth = 3;
                ctx.shadowBlur = 10;
                ctx.setLineDash(solid ? [] : [4, 6]);
            } else {
                // airway
                ctx.lineWidth = 3;
                ctx.shadowBlur = 8;
                ctx.setLineDash(solid ? [] : [5, 8]);
            }
        };

        // ── Segment 1: from → vehicle position (solid – already travelled) ───
        var splitStep = Math.round(tProgress * STEPS);
        if (splitStep > 0) {
            ctx.save();
            ctx.beginPath();
            for (var s1 = 0; s1 <= splitStep; s1++) {
                var p1 = calcBezierPoint(s1 / STEPS, from.x, from.y, arc.cx, arc.cy, to.x, to.y);
                if (s1 === 0) { ctx.moveTo(p1.x, p1.y); } else { ctx.lineTo(p1.x, p1.y); }
            }
            ctx.strokeStyle = col;
            ctx.shadowColor = col;
            applyLineStyle(true);   // SOLID
            ctx.stroke();
            ctx.restore();
        }

        // ── Segment 2: vehicle position → destination (dotted – remaining) ───
        if (splitStep < STEPS) {
            ctx.save();
            ctx.beginPath();
            for (var s2 = splitStep; s2 <= STEPS; s2++) {
                var p2 = calcBezierPoint(s2 / STEPS, from.x, from.y, arc.cx, arc.cy, to.x, to.y);
                if (s2 === splitStep) { ctx.moveTo(p2.x, p2.y); } else { ctx.lineTo(p2.x, p2.y); }
            }
            ctx.strokeStyle = col + "99";   // slightly faded for remaining portion
            ctx.shadowColor = col;
            ctx.shadowBlur = 3;
            applyLineStyle(false);  // DOTTED
            ctx.stroke();
            ctx.restore();
        }
    }

    // ── Vehicle icon ──────────────────────────────────────────────────────────

    // ── SVG image cache ───────────────────────────────────────────────────────

    private getCachedImage(vehicleType: string, col: string, size: number): HTMLImageElement {
        var key = vehicleType + "|" + col + "|" + size;
        if (this.imgCache[key]) { return this.imgCache[key]; }
        var svgStr = getVehicleSVG(vehicleType, col, size);
        var img = new Image();
        var self = this;
        img.onload = function () {
            // Image is now ready; store in cache.
            self.imgCache[key] = img;
        };
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgStr);
        // Speculatively store it; drawImage will silently skip if not ready yet
        // and on the next frame it will be fully loaded.
        this.imgCache[key] = img;
        return img;
    }

    // ── Find the parameter t on the Bézier closest to a canvas point ──────────

    private bezierTForPoint(
        px: number, py: number,
        x1: number, y1: number,
        cx: number, cy: number,
        x2: number, y2: number
    ): number {
        var bestT = 0.5;
        var bestDist = Infinity;
        for (var si = 0; si <= 60; si++) {
            var tt = si / 60;
            var bz = calcBezierPoint(tt, x1, y1, cx, cy, x2, y2);
            var d = (bz.x - px) * (bz.x - px) + (bz.y - py) * (bz.y - py);
            if (d < bestDist) { bestDist = d; bestT = tt; }
        }
        return bestT;
    }

    private renderVehicle(
        ctx: CanvasRenderingContext2D,
        from: Point2D, to: Point2D, arc: ArcResult,
        col: string, tProgress: number,
        vehicleType: string, label: string, idx: number
    ): void {
        var SIZE = 32;
        var pulse = (Math.sin(this.tick * 0.07 + idx * 1.8) + 1) / 2;

        // ── Compute the EXACT on-curve point and tangent angle ──────────────
        // tProgress is already clamped [0.01, 0.99] by geographicProgressT.
        // calcBezierPoint returns both position AND the tangent angle at t,
        // so the icon is guaranteed to be ON the drawn Bézier line.
        var onCurve = calcBezierPoint(tProgress, from.x, from.y, arc.cx, arc.cy, to.x, to.y);
        var travelAngleDeg = onCurve.angle; // tangent direction in degrees

        // ── Pulsing ring – centred on the curve ─────────────────────────────
        ctx.save();
        ctx.beginPath();
        ctx.arc(onCurve.x, onCurve.y, SIZE * 0.55 + pulse * 7, 0, Math.PI * 2);
        ctx.strokeStyle = col + "45";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();

        // ── Centre dot ──────────────────────────────────────────────────────
        ctx.save();
        ctx.beginPath();
        ctx.arc(onCurve.x, onCurve.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = col; ctx.shadowColor = col; ctx.shadowBlur = 10;
        ctx.fill();
        ctx.restore();

        // ── Vehicle icon, rotated to face direction of travel ───────────────
        var img = this.getCachedImage(vehicleType, col, SIZE);
        var vt = (vehicleType || "").toLowerCase().trim();

        ctx.save();
        ctx.translate(onCurve.x, onCurve.y);   // ← always ON the curve

        if (vt === "airway") {
            // The star SVG is drawn pointing up (-90°); offset by -90 so it
            // aligns with the Bézier tangent direction.
            ctx.rotate((travelAngleDeg - 90) * Math.PI / 180);
        } else {
            // Truck / boat SVGs face right (0°); just rotate to tangent.
            ctx.rotate(travelAngleDeg * Math.PI / 180);
        }

        ctx.shadowColor = col; ctx.shadowBlur = 12;
        if (img.complete && img.naturalWidth > 0) {
            ctx.drawImage(img, -SIZE / 2, -SIZE / 2, SIZE, SIZE);
        } else {
            // Fallback coloured circle until SVG loads (ready on next frame)
            ctx.beginPath(); ctx.arc(0, 0, SIZE / 2, 0, Math.PI * 2);
            ctx.fillStyle = col; ctx.fill();
        }
        ctx.restore();

        // ── Vehicle ID label above the icon ─────────────────────────────────
        ctx.save();
        ctx.font = "bold 9px Segoe UI, Arial, sans-serif";
        var tw = ctx.measureText(label).width;
        var lx = onCurve.x - tw / 2 - 5;
        var ly = onCurve.y - SIZE / 2 - 20;
        ctx.fillStyle = "rgba(255,255,255,0.93)";
        drawRoundedRect(ctx, lx, ly, tw + 10, 14, 4);
        ctx.fill();
        ctx.strokeStyle = col + "60"; ctx.lineWidth = 1; ctx.stroke();
        ctx.fillStyle = col; ctx.textAlign = "center";
        ctx.fillText(label, onCurve.x, ly + 10);
        ctx.restore();
    }

    // ── Endpoints ─────────────────────────────────────────────────────────────

    private renderEndpoints(
        ctx: CanvasRenderingContext2D,
        from: Point2D, to: Point2D,
        col: string, status: string
    ): void {
        // ── ORIGIN dot (open circle) ────────────────────────────────────────
        ctx.save();
        ctx.beginPath(); ctx.arc(from.x, from.y, 5, 0, Math.PI * 2);
        ctx.fillStyle = "#fff"; ctx.strokeStyle = col;
        ctx.lineWidth = 2; ctx.shadowColor = col; ctx.shadowBlur = 6;
        ctx.fill(); ctx.stroke();
        ctx.restore();

        // Small "FROM" triangle/arrow on the origin to show departure direction
        // (points toward the first stretch of the arc).
        // We draw a tiny filled triangle at `from` pointing away from the route start.
        ctx.save();
        ctx.fillStyle = col;
        ctx.shadowColor = col; ctx.shadowBlur = 4;
        // Draw an upward-pointing "flag" arrow 10px above the from-dot.
        ctx.beginPath();
        ctx.moveTo(from.x, from.y - 7);
        ctx.lineTo(from.x - 5, from.y - 15);
        ctx.lineTo(from.x + 5, from.y - 15);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // ── DESTINATION dot ─────────────────────────────────────────────────
        var s = (status || "").toLowerCase().trim();
        ctx.save();
        ctx.beginPath(); ctx.arc(to.x, to.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = (s === "delivered" || s === "completed") ? col : "#fff";
        ctx.strokeStyle = col; ctx.lineWidth = 2.5;
        ctx.shadowColor = col; ctx.shadowBlur = 10;
        ctx.fill(); ctx.stroke();

        // Target cross-hair lines around destination
        ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.shadowBlur = 0;
        var cdx = [-12, 12, 0, 0];
        var cdy = [0, 0, -12, 12];
        for (var ci = 0; ci < 4; ci++) {
            ctx.beginPath();
            ctx.moveTo(to.x + (cdx[ci] > 0 ? 7 : cdx[ci] < 0 ? -7 : 0),
                to.y + (cdy[ci] > 0 ? 7 : cdy[ci] < 0 ? -7 : 0));
            ctx.lineTo(to.x + cdx[ci], to.y + cdy[ci]);
            ctx.stroke();
        }
        ctx.restore();
    }

    // ── Direction arrowhead along the route ───────────────────────────────────
    //
    // Draws two filled arrowheads at t≈0.3 and t≈0.7 on the Bézier so the
    // viewer immediately sees which way the route is going.

    private renderRouteArrows(
        ctx: CanvasRenderingContext2D,
        from: Point2D, arc: ArcResult, to: Point2D,
        col: string
    ): void {
        var arrowTs = [0.30, 0.70];
        for (var ai = 0; ai < arrowTs.length; ai++) {
            var bz = calcBezierPoint(arrowTs[ai], from.x, from.y, arc.cx, arc.cy, to.x, to.y);
            var angleRad = bz.angle * Math.PI / 180;
            var aLen = 9;   // arrowhead half-base length
            var aWid = 5;   // arrowhead wing width

            ctx.save();
            ctx.translate(bz.x, bz.y);
            ctx.rotate(angleRad);
            ctx.beginPath();
            ctx.moveTo(aLen, 0);               // tip
            ctx.lineTo(-aLen, -aWid);          // left wing
            ctx.lineTo(-aLen * 0.4, 0);        // inner notch
            ctx.lineTo(-aLen, aWid);           // right wing
            ctx.closePath();
            ctx.fillStyle = col;
            ctx.shadowColor = col;
            ctx.shadowBlur = 6;
            ctx.fill();
            ctx.restore();
        }
    }

    // ── HUD refresh ───────────────────────────────────────────────────────────

    private refreshHUD(): void {
        var el = document.getElementById("dt_hudStats");
        if (!el) { return; }
        if (this.deliveries.length === 0) { el.textContent = "—"; return; }

        var air = 0, road = 0, water = 0, transit = 0, completed = 0, pending = 0;
        for (var i = 0; i < this.deliveries.length; i++) {
            var d = this.deliveries[i];
            var vt = (d.vehicleType || "").toLowerCase().trim();
            var st = (d.status || "").toLowerCase().trim();
            if (vt === "airway") { air++; }
            if (vt === "roadway") { road++; }
            if (vt === "waterway") { water++; }
            if (st === "in transit") { transit++; }
            if (st === "completed" || st === "delivered") { completed++; }
            if (st === "pending") { pending++; }
        }

        el.textContent =
            "✈ " + air + "   |   🚛 " + road + "   |   🚢 " + water +
            "   |   Active: " + transit +
            "   |   Completed: " + completed +
            "   |   Pending: " + pending +
            "   |   Total: " + this.deliveries.length;
    }

    // ── Tooltip ───────────────────────────────────────────────────────────────

    private onHover(e: MouseEvent): void {
        if (!this.mapReady || this.deliveries.length === 0) { return; }
        var rect = this.canvas.getBoundingClientRect();
        var mx = e.clientX - rect.left;
        var my = e.clientY - rect.top;

        for (var fi = 0; fi < this.deliveries.length; fi++) {
            var d = this.deliveries[fi];
            var col = getVehicleColour(d.vehicleType, d.status);
            var st = (d.status || "").toLowerCase().trim();
            var isCompleted = (st === "completed" || st === "delivered");

            // ── Recompute the EXACT same on-curve point used during drawing ──
            var vtH = (d.vehicleType || "").toLowerCase().trim();
            var cfH = (vtH === "airway") ? 0.28 : (vtH === "waterway") ? 0.06 : 0.03;
            var fromH = this.toCanvas(d.fromLat, d.fromLng);
            var toH = this.toCanvas(d.toLat, d.toLng);
            var arcH = calcArcControl(fromH.x, fromH.y, toH.x, toH.y, cfH);

            var tH: number;
            if (hasValidCurrentCoords(d)) {
                tH = geographicProgressT(
                    d.fromLat, d.fromLng,
                    d.toLat, d.toLng,
                    d.currentLat, d.currentLng
                );
            } else {
                tH = 0.5;
            }

            // For completed deliveries the icon is not drawn; still allow hover
            // on the destination endpoint (larger 12px hit radius).
            var hitPt: Point2D;
            var hitRadius: number;
            if (isCompleted) {
                hitPt = toH;    // destination circle
                hitRadius = 12;
            } else {
                hitPt = calcBezierPoint(tH, fromH.x, fromH.y, arcH.cx, arcH.cy, toH.x, toH.y);
                hitRadius = 26;
            }

            var dist = Math.sqrt((mx - hitPt.x) * (mx - hitPt.x) + (my - hitPt.y) * (my - hitPt.y));
            if (dist >= hitRadius) { continue; }

            var vtl = vtH;
            var typeIcon = vtl === "roadway" ? "🚛" : vtl === "waterway" ? "🚢" : "✈";
            var typeLabel = vtl === "roadway" ? "Roadway" : vtl === "waterway" ? "Waterway" : "Airway";

            // Current position line — show real coords if available, else computed
            var onCurvePt = calcBezierPoint(tH, fromH.x, fromH.y, arcH.cx, arcH.cy, toH.x, toH.y);
            var onCurveLl = this.map.containerPointToLatLng(L.point(onCurvePt.x, onCurvePt.y));
            var curLine: string;
            if (hasValidCurrentCoords(d)) {
                curLine = "<span style='color:" + col + ";font-size:9.5px;font-weight:600;'>" +
                    d.currentLat.toFixed(4) + "°, " + d.currentLng.toFixed(4) + "°</span>";
            } else if (isCompleted) {
                curLine = "<span style='color:" + col + ";font-size:9.5px;font-weight:600;'>At destination</span>";
            } else {
                // Fallback: reverse-project the on-curve canvas point to lat/lng
                curLine = "<span style='color:#888;font-size:9.5px;font-weight:600;'>" +
                    onCurveLl.lat.toFixed(4) + "°, " + onCurveLl.lng.toFixed(4) + "° (est.)</span>";
            }

            this.tooltip.innerHTML =
                "<div style='display:flex;align-items:center;gap:6px;" +
                "border-bottom:1px solid rgba(0,80,200,0.10);padding-bottom:6px;margin-bottom:6px;'>" +
                "<span style='font-size:18px;'>" + typeIcon + "</span>" +
                "<div><div style='color:" + col + ";font-weight:700;font-size:11.5px;line-height:1.2;'>" + d.vehicleId + "</div>" +
                "<div style='color:#8a9ab8;font-size:9px;font-weight:600;letter-spacing:0.8px;text-transform:uppercase;'>" + typeLabel + "</div></div></div>" +
                "<div style='margin-bottom:6px;'>" +
                "<span style='color:#8a9ab8;font-size:9px;font-weight:600;text-transform:uppercase;letter-spacing:0.7px;display:block;'>Status</span>" +
                "<span style='color:" + col + ";font-weight:700;font-size:10px;'>" + d.status + "</span></div>" +
                "<div style='background:rgba(0,80,200,0.04);border-radius:6px;padding:6px 8px;" +
                "border:1px solid rgba(0,80,200,0.08);font-size:9.5px;line-height:2;'>" +
                "<div style='display:flex;justify-content:space-between;align-items:center;'>" +
                "<span style='color:#8a9ab8;font-weight:600;text-transform:uppercase;font-size:8.5px;letter-spacing:0.7px;'>📍 From</span>" +
                "<span style='color:#1a2a4a;font-weight:600;'>" + d.fromLat.toFixed(4) + "°,&nbsp;" + d.fromLng.toFixed(4) + "°</span></div>" +
                "<div style='display:flex;justify-content:space-between;align-items:center;'>" +
                "<span style='color:#8a9ab8;font-weight:600;text-transform:uppercase;font-size:8.5px;letter-spacing:0.7px;'>🎯 To</span>" +
                "<span style='color:#1a2a4a;font-weight:600;'>" + d.toLat.toFixed(4) + "°,&nbsp;" + d.toLng.toFixed(4) + "°</span></div>" +
                "<div style='display:flex;justify-content:space-between;align-items:center;" +
                "border-top:1px dashed rgba(0,80,200,0.12);margin-top:2px;padding-top:2px;'>" +
                "<span style='color:#8a9ab8;font-weight:600;text-transform:uppercase;font-size:8.5px;letter-spacing:0.7px;'>📡 Current</span>" +
                curLine + "</div></div>";

            this.tooltip.style.display = "block";
            this.tooltip.style.left = Math.min(mx + 16, this.width - 230) + "px";
            this.tooltip.style.top = Math.max(my - 10, 44) + "px";
            return;
        }
        this.tooltip.style.display = "none";
    }

    public getFormattingModel(): powerbi.visuals.FormattingModel {
        return ({ sections: [] } as any) as powerbi.visuals.FormattingModel;
    }
}
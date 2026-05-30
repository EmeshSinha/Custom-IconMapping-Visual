# 📦 Delivery Tracker (IconMapping Custom Visual)

A premium, high-performance **Power BI Custom Visual** built on top of **Leaflet** maps and HTML5 canvas layers, designed to track global shipments, visualize logistics routes, and monitor real-time vehicle telemetry dynamically.

![Delivery Tracker Preview](assets/icon.png)

---

## 🚀 Key Features

*   **Multi-Modal Route Visualizations**: Custom line styling and geometry optimized for transport type:
    *   **Airway** ✈️: Fades-in high-curvature Bézier arcs representing air traffic paths.
    *   **Roadway** 🚗: Uses dash-patterned lower-curvature paths simulating ground roads.
    *   **Waterway** 🚢: Draws smooth, wave-like dashed lines across marine routes.
*   **Dynamic Telemetry Tracking**: Renders fully responsive vehicle SVG icons (airplanes, cargo ships, or logistics trucks) lock-oriented along calculated routes.
*   **Segmented Path Progression**:
    *   **Travelled Route**: Rendered as a solid, high-visibility line behind the vehicle.
    *   **Remaining Route**: Rendered as a dotted, slightly faded path leading to the destination.
*   **Unified Color-by-Status Palette**: Color tokens map seamlessly between interactive legends, HUD elements, and vehicles:
    *   🟢 **Completed / Delivered**: Green (`#00bb55`)
    *   🔵 **In Transit**: Blue (`#0066ff`)
    *   🟠 **Pending**: Orange (`#ff8800`)
*   **Sophisticated HUD & Interactive Legend**: Real-time stats display in a heads-up overlay, with zoom buttons, a "fit bounds" toggle, and a clean vehicle/status legend.
*   **Smooth Pan, Zoom & Interaction**: Integrates Mapbox/Carto light basemaps with bounding limits, touch support, mouse-wheel zooming, and canvas overlay synchronization.

---

## 📊 Data Mapping & Configuration

To activate the visual, map the following data roles in your Power BI fields pane:

### Required Fields
| Field Role | Data Type | Description |
| :--- | :--- | :--- |
| **From Latitude** | Numeric | Starting coordinates (Latitude) |
| **From Longitude** | Numeric | Starting coordinates (Longitude) |
| **To Latitude** | Numeric | Destination coordinates (Latitude) |
| **To Longitude** | Numeric | Destination coordinates (Longitude) |

### Optional Fields
| Field Role | Data Type | Description |
| :--- | :--- | :--- |
| **Vehicle ID** | Text / ID | Unique identifier for shipment / cargo unit |
| **Vehicle Type** | Text | Normalizes and maps to `"roadway"`, `"waterway"`, or `"airway"` icons |
| **Status** | Text | Current status (`"In Transit"`, `"Completed"`, `"Pending"`) |
| **Current Latitude** | Numeric | Real-time telemetry latitude coordinates for active tracking |
| **Current Longitude** | Numeric | Real-time telemetry longitude coordinates for active tracking |

---

## 🛠️ Development & Build Commands

### Prerequisites
Make sure you have [Node.js](https://nodejs.org/) (LTS recommended) and [Power BI Visuals Tools](https://github.com/microsoft/PowerBI-visuals-tools) (`pbiviz`) installed.

```bash
# Install required dependencies
npm install
```

### Run Locally (Dev Mode)
To spin up a local development server hosting the visual:
```bash
npm start
```
*Once running, you can add a **Developer Visual** container inside Power BI Service (app.powerbi.com) or Power BI Desktop to test your changes live on port `8080`.*

### Build and Package
To build the visual package file (`.pbiviz`) ready for deployment and import into Power BI reports:
```bash
npm run package
```
*The packaged file will be generated under the `dist/` directory.*

### Code Quality & Linting
Run the ESLint suite to check for formatting and code standards compliance:
```bash
npm run lint
```

---

## 📁 Repository Structure

```
├── .vscode/                 # Recommended workspace settings and launch configurations
├── assets/                  # Visual resources (icon, visual assets)
├── src/
│   ├── visual.ts            # Primary rendering logic, Leaflet map, and Canvas drawing
│   └── settings.ts          # Power BI format pane settings
├── style/
│   └── visual.less          # Custom Less style definitions
├── capabilities.json        # Power BI field dataRoles and schema mappings
├── pbiviz.json              # Custom Visual packaging metadata
├── package.json             # NPM package scripts and dependencies
└── .gitignore               # Ignored build artifacts and package-lock folders
```

---

## 📝 License
This project is licensed under the [MIT License](LICENSE) - see the [package.json](package.json) file for details.

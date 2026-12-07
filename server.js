require("dotenv").config();
const express = require("express");
const cors    = require("cors");

const authRoutes           = require("./src/routes/auth.routes");
const userRoutes           = require("./src/routes/user.routes");
const serviceRequestRoutes = require("./src/routes/service-request.routes");
const bidsRoutes           = require("./src/routes/bids.routes");
const ratingsRoutes        = require("./src/routes/ratings.routes");
const paymentsRoutes       = require("./src/routes/payments.routes");
const aiRoutes             = require("./src/routes/ai.routes");
const notifRoutes          = require("./src/routes/notifications.routes");
const adminRoutes          = require("./src/routes/admin.routes");
const scheduleRoutes       = require("./src/routes/schedule.routes");
const storeRoutes          = require("./src/routes/store.routes");
const rechargeRoutes       = require("./src/routes/recharge.routes");
const mapsRoutes           = require("./src/routes/maps.routes");

const app = express();
app.use(cors());
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));

// ── Rutas con prefijo /api/ ───────────────────────────────────────────────
app.use("/api/auth",             authRoutes);
app.use("/api/usuarios",         userRoutes);
app.use("/api/service-requests", serviceRequestRoutes);
app.use("/api/bids",             bidsRoutes);
app.use("/api/ratings",          ratingsRoutes);
app.use("/api/payments",         paymentsRoutes);
app.use("/api/payments",         rechargeRoutes);
app.use("/api/ai",               aiRoutes);
app.use("/api/notifications",    notifRoutes);
app.use("/api/admin",            adminRoutes);
app.use("/api/schedule",         scheduleRoutes);
app.use("/api/store",            storeRoutes);
app.use("/api/maps",             mapsRoutes);

// ── Compatibilidad sin prefijo /api ──────────────────────────────────────
app.use("/auth",             authRoutes);
app.use("/usuarios",         userRoutes);
app.use("/service-request",  serviceRequestRoutes);
app.use("/service-requests", serviceRequestRoutes);
app.use("/bids",             bidsRoutes);
app.use("/ratings",          ratingsRoutes);
app.use("/payments",         paymentsRoutes);
app.use("/payments",         rechargeRoutes);
app.use("/ai",               aiRoutes);
app.use("/notifications",    notifRoutes);
app.use("/admin",            adminRoutes);
app.use("/schedule",         scheduleRoutes);
app.use("/store",            storeRoutes);
app.use("/maps",             mapsRoutes);


app.get("/", (req, res) => {
  res.json({ ok: true, message: "StyleApp API v2 funcionando" });
});

app.use((req, res) => {
  res.status(404).json({ ok: false, error: `Endpoint no encontrado: ${req.method} ${req.path}` });
});

app.use((err, req, res, next) => {
  console.error("ERROR GLOBAL:", err);
  res.status(err.status || 500).json({ ok: false, error: err.message || "Error interno" });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Backend corriendo en http://localhost:${PORT}`);
  try {
    const { startExpiryJob } = require("./src/jobs/serviceExpiry");
    startExpiryJob();
  } catch (e) {
    console.warn("No se pudo iniciar serviceExpiry job:", e.message);
  }
});

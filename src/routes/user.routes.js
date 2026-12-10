const express = require("express");
const router  = express.Router();
const auth    = require("../middleware/auth.middleware");
const User    = require("../models/user.model");

const PROFESSIONAL_ROLES = ["barber", "estilista"];

// GET /usuarios/me/:id
// - Propio usuario o admin: perfil completo
// - Profesional con servicio activo asignado de ese cliente: solo datos de contacto
// - Cualquier otro caso: 403
router.get("/me/:id", auth, async (req, res) => {
  try {
    // Validar que id sea un número válido
    const id = parseInt(req.params.id);
    if (!id || isNaN(id)) {
      return res.status(400).json({ error: "ID inválido" });
    }

    const isOwner = Number(req.user.id) === id;
    const isAdmin = req.user.role === "admin";
    const forbidden = () =>
      res.status(403).json({ error: "No tienes permiso para ver este perfil" });

    if (isOwner || isAdmin) {
      const user = await User.findById(id);
      if (!user) {
        return res.status(404).json({ error: "Usuario no encontrado" });
      }
      return res.json({ ok: true, user });
    }

    // Profesional: solo si atiende un servicio activo de este cliente.
    // Sin relacion se responde 403 (no 404) para no revelar si el usuario existe.
    if (!PROFESSIONAL_ROLES.includes(req.user.role)) return forbidden();
    const allowed = await User.hasActiveServiceWithClient(Number(req.user.id), id);
    if (!allowed) return forbidden();

    const client = await User.findById(id);
    if (!client) {
      return res.status(404).json({ error: "Usuario no encontrado" });
    }
    const { name, phone, profile_photo } = client;
    return res.json({ ok: true, user: { id: client.id, name, phone, profile_photo } });
  } catch (error) {
    console.error("❌ Error usuario:", error);
    res.status(500).json({ error: "Error del servidor" });
  }
});

module.exports = router;

const express = require("express");
const router  = express.Router();
const auth    = require("../middleware/auth.middleware");
const User    = require("../models/user.model");

// GET /usuarios/me/:id — solo el propio usuario o un admin
router.get("/me/:id", auth, async (req, res) => {
  try {
    // Validar que id sea un número válido
    const id = parseInt(req.params.id);
    if (!id || isNaN(id)) {
      return res.status(400).json({ error: "ID inválido" });
    }

    const isOwner = Number(req.user.id) === id;
    const isAdmin = req.user.role === "admin";
    if (!isOwner && !isAdmin) {
      return res.status(403).json({ error: "No tienes permiso para ver este perfil" });
    }

    const user = await User.findById(id);

    if (!user) {
      return res.status(404).json({ error: "Usuario no encontrado" });
    }

    res.json({ ok: true, user });
  } catch (error) {
    console.error("❌ Error usuario:", error);
    res.status(500).json({ error: "Error del servidor" });
  }
});

module.exports = router;

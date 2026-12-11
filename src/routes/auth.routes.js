// src/routes/auth.routes.js
const express        = require("express");
const router         = express.Router();
const auth           = require("../middleware/auth.middleware");
const authController = require("../controllers/auth.controller");

router.post("/register",        authController.register);
router.post("/login",           authController.login);
router.get("/me",               auth, authController.me);
router.get("/professional-stats", auth, authController.professionalStats);
router.patch("/profile",          auth, authController.updateProfile);

// Recuperar contraseña (sin autenticación)
router.post("/forgot-password", authController.forgotPassword);
router.get("/reset-password",   authController.redirectResetPassword);
router.post("/reset-password",  authController.resetPassword);

// Cambiar contraseña (requiere estar logueado)
router.post("/change-password", auth, authController.changePassword);

module.exports = router;
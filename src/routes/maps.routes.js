// src/routes/maps.routes.js
const express    = require("express");
const router     = express.Router();
const controller = require("../controllers/maps.controller");

// Sin autenticacion
router.get("/route", controller.getRoute);

module.exports = router;

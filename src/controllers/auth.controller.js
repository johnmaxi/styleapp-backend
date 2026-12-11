// src/controllers/auth.controller.js
const pool   = require("../db/db");
const bcrypt = require("bcryptjs");
const jwt    = require("jsonwebtoken");
const crypto = require("crypto");

// Email service — carga con fallback para evitar crash si no existe
let emailService = null;
try {
  emailService = require("../services/email.service");
} catch (e) {
  console.warn("email.service no disponible:", e.message);
}

function sendEmail(method, args) {
  try {
    if (emailService && emailService[method]) {
      emailService[method](args).catch(() => {});
    }
  } catch {}
}

// ── Envío de email con Resend (HTTPS, no SMTP — funciona en Railway) ──────
async function sendResendEmail({ to, subject, html }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn("RESEND_API_KEY no configurado — email no enviado");
    return;
  }
  const fromEmail = process.env.MAIL_FROM || "noreply@styleapp.com.co";
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      from: `StyleApp <${fromEmail}>`,
      to: [to],
      subject,
      html,
    }),
  });
  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Resend error ${response.status}: ${err}`);
  }
  return response.json();
}

const VALID_ROLES        = ["client", "barber", "estilista", "admin"];
const PROFESSIONAL_ROLES = ["barber", "estilista"];

// ── Notificar al admin cuando se registra un profesional ──────────────────
async function notifyAdminNewProfessional(professional) {
  try {
    const admins = await pool.query(
      `SELECT push_token FROM users WHERE role='admin' AND push_token IS NOT NULL`
    );
    if (!admins.rows.length) return;

    const tokens = admins.rows.map(a => a.push_token);
    await fetch("https://exp.host/--/api/v2/push/send", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(tokens.map(token => ({
        to:        token,
        title:     "🔔 Nuevo registro de profesional",
        body:      `${professional.name} (${professional.role}) solicita activación de cuenta.`,
        data:      { type: "new_professional", professional_id: professional.id },
        sound:     "default",
        priority:  "high",
        channelId: "styleapp-urgent",
      }))),
    });
  } catch (e) {
    console.warn("notifyAdminNewProfessional error:", e.message);
  }
}

exports.register = async (req, res) => {
  try {
    const {
      name, email, password, phone, role = "client", gender,
      address, city, neighborhood,
      payment_methods, payment_method, account_number,
      document_type, document_number, portfolio = [],
      cedula_doc, diploma_doc, id_front, id_back, diploma,
      profile_photo, antecedentes_doc,
    } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ ok: false, error: "Nombre, email y contrasena son obligatorios" });
    }
    if (!VALID_ROLES.includes(role)) {
      return res.status(400).json({ ok: false, error: `Rol invalido. Permitidos: ${VALID_ROLES.join(", ")}` });
    }

    // FIX: comparar email en minúsculas para evitar duplicados por capitalización
    const existing = await pool.query(`SELECT id FROM users WHERE LOWER(email)=LOWER($1)`, [email]);
    if (existing.rowCount > 0) {
      return res.status(400).json({ ok: false, error: "El email ya esta registrado" });
    }

    const isProfessional  = PROFESSIONAL_ROLES.includes(role);
    const hash            = await bcrypt.hash(password, 10);
    const resolvedIdFront = cedula_doc || id_front || null;
    const resolvedDiploma = diploma_doc || diploma || null;
    const resolvedPayment = Array.isArray(payment_methods)
      ? payment_methods.join(",")
      : payment_method || null;

    const isActive = isProfessional ? false : true;

    const result = await pool.query(
      `INSERT INTO users
       (name, email, password, role, phone, gender,
        address, city, neighborhood,
        payment_method, account_number,
        document_type, document_number,
        portfolio, id_front, id_back, profile_photo, diploma,
        is_active, registration_status, antecedentes_doc)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
       RETURNING id, name, email, role, phone, gender,
                 address, city, neighborhood, profile_photo, is_active`,
      [
        name, email.toLowerCase().trim(), hash, role, phone || null, gender || null,
        address || null, city || null, neighborhood || null,
        resolvedPayment, account_number || null,
        document_type || null, document_number || null,
        JSON.stringify(portfolio || []),
        resolvedIdFront, id_back || null, profile_photo || null, resolvedDiploma,
        isActive,
        isProfessional ? "pending" : "approved",
        antecedentes_doc || null,
      ]
    );

    const newUser = result.rows[0];

    if (isProfessional) {
      notifyAdminNewProfessional(newUser).catch(() => {});
      sendEmail("sendWelcomeProfessionalEmail", { name: newUser.name, email: newUser.email, role: newUser.role });
    }

    return res.status(201).json({
      ok:   true,
      user: newUser,
      message: isProfessional
        ? "Registro exitoso. Tu cuenta esta en revision. El administrador validara tu identidad, antecedentes y diplomas en las proximas 24 horas. Recibiras una notificacion con el resultado."
        : "Registro exitoso. Bienvenido a Style!",
      pending_validation: isProfessional,
    });
  } catch (error) {
    console.error("REGISTER ERROR:", error);
    return res.status(500).json({ ok: false, error: "Error registrando usuario: " + error.message });
  }
};

exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: "Email y contrasena son requeridos" });
    }

    // FIX: buscar email en minúsculas — resuelve "credenciales inválidas" por capitalización
    const result = await pool.query(
      `SELECT id, email, password, role, gender, name, profile_photo,
              rating, phone, address, city, neighborhood,
              is_active, registration_status, registration_rejection_reason,
              last_login_at
       FROM users WHERE LOWER(email) = LOWER($1)`,
      [email.trim()]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ error: "Credenciales invalidas" });
    }

    const user         = result.rows[0];
    const validPassword = await bcrypt.compare(password, user.password);
    if (!validPassword) {
      return res.status(401).json({ error: "Credenciales invalidas" });
    }

    if (PROFESSIONAL_ROLES.includes(user.role)) {
      if (user.registration_status === "pending") {
        return res.status(403).json({
          error: "Tu cuenta esta pendiente de aprobacion. Recibiras una notificacion en las proximas 24 horas.",
          registration_status: "pending",
        });
      }
      if (user.registration_status === "rejected") {
        return res.status(403).json({
          error: `Tu registro fue rechazado. Motivo: ${user.registration_rejection_reason || "Documentos invalidos"}. Contacta al soporte.`,
          registration_status: "rejected",
        });
      }
    }

    const token = jwt.sign(
      { id: user.id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || "7d" }
    );

    let approval_message = null;
    if (PROFESSIONAL_ROLES.includes(user.role)) {
      const isFirstLogin = !user.last_login_at;
      if (isFirstLogin && user.registration_status === "approved") {
        approval_message = "✅ ¡Tu cuenta fue aprobada! Ya puedes recibir y aceptar servicios en StyleApp.";
      }
      if (isFirstLogin) {
        await pool.query(
          `UPDATE users SET last_login_at = NOW() WHERE id = $1`,
          [user.id]
        ).catch(() => {});
      }
    }

    return res.json({
      token,
      approval_message,
      user: {
        id:                  user.id,
        email:               user.email,
        role:                user.role,
        gender:              user.gender,
        name:                user.name,
        profile_photo:       user.profile_photo,
        rating:              user.rating,
        phone:               user.phone,
        address:             user.address,
        city:                user.city,
        neighborhood:        user.neighborhood,
        is_active:           user.is_active,
        registration_status: user.registration_status,
      },
    });
  } catch (error) {
    console.error("LOGIN ERROR:", error);
    return res.status(500).json({ error: "Error interno" });
  }
};

// ── Recuperar contraseña — envía correo con Resend ───────────────────────
exports.forgotPassword = async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ message: "Email requerido" });

  try {
    const result = await pool.query(
      "SELECT id, name FROM users WHERE LOWER(email) = LOWER($1)",
      [email.trim()]
    );

    // Siempre responde igual (no revelar si el correo existe)
    if (result.rows.length === 0) {
      return res.json({ message: "Si el correo está registrado, recibirás un enlace." });
    }

    const user    = result.rows[0];
    const token   = crypto.randomBytes(32).toString("hex");
    const expires = new Date(Date.now() + 60 * 60 * 1000); // 1 hora

    await pool.query(
      `UPDATE users SET reset_token = $1, reset_token_expires = $2 WHERE id = $3`,
      [token, expires, user.id]
    );

    const backendUrl = process.env.BACKEND_URL || "https://styleapp-backend-production.up.railway.app";
    const resetLink  = `${backendUrl}/api/auth/reset-password?token=${token}`;

    // Usar Resend en lugar de nodemailer (Railway bloquea SMTP)
    await sendResendEmail({
      to: email.trim(),
      subject: "Recupera tu contraseña — StyleApp",
      html: `
        <div style="font-family:sans-serif;max-width:480px;margin:auto;padding:32px;background:#000;color:#fff;border-radius:12px">
          <h2 style="color:#D4AF37">StyleApp ✂️</h2>
          <p>Hola ${user.name || ""},</p>
          <p>Recibimos una solicitud para restablecer tu contraseña.</p>
          <a href="${resetLink}"
             style="display:inline-block;background:#D4AF37;color:#000;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:700;margin:16px 0">
            Restablecer contraseña
          </a>
          <p style="color:#aaa;font-size:13px">Este enlace expira en 1 hora.<br>Si no solicitaste esto, ignora este correo.</p>
        </div>
      `,
    });

    res.json({ message: "Si el correo está registrado, recibirás un enlace." });
  } catch (err) {
    console.error("forgotPassword error:", err);
    res.status(500).json({ message: "Error interno al enviar correo" });
  }
};

// ── Redirigir el enlace del correo (HTTPS) al deep link de la app ─────────
exports.redirectResetPassword = (req, res) => {
  const token = typeof req.query.token === "string" ? req.query.token : "";

  // Solo aceptar tokens con el formato generado en forgotPassword (64 hex)
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    return res.status(400).send("Enlace inválido o incompleto.");
  }

  res.redirect(302, `styleapp://reset-password?token=${token}`);
};

// ── Restablecer contraseña con token del correo ──────────────────────────
exports.resetPassword = async (req, res) => {
  const { token, newPassword } = req.body;
  if (!token || !newPassword) {
    return res.status(400).json({ message: "Token y nueva contraseña requeridos" });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres" });
  }

  try {
    const result = await pool.query(
      `SELECT id FROM users WHERE reset_token = $1 AND reset_token_expires > NOW()`,
      [token]
    );

    if (result.rows.length === 0) {
      return res.status(400).json({ message: "Token inválido o expirado" });
    }

    const hashed = await bcrypt.hash(newPassword, 10);

    await pool.query(
      `UPDATE users SET password = $1, reset_token = NULL, reset_token_expires = NULL WHERE id = $2`,
      [hashed, result.rows[0].id]
    );

    res.json({ message: "Contraseña actualizada correctamente" });
  } catch (err) {
    console.error("resetPassword error:", err);
    res.status(500).json({ message: "Error interno" });
  }
};

// ── Cambiar contraseña (usuario autenticado) ─────────────────────────────
exports.changePassword = async (req, res) => {
  const userId = req.user?.id;
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ message: "Campos requeridos" });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ message: "La nueva contraseña debe tener al menos 6 caracteres" });
  }

  try {
    const result = await pool.query("SELECT password FROM users WHERE id = $1", [userId]);
    if (result.rows.length === 0) {
      return res.status(404).json({ message: "Usuario no encontrado" });
    }

    const valid = await bcrypt.compare(currentPassword, result.rows[0].password);
    if (!valid) {
      return res.status(401).json({ message: "Contraseña actual incorrecta" });
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await pool.query("UPDATE users SET password = $1 WHERE id = $2", [hashed, userId]);

    res.json({ message: "Contraseña cambiada correctamente" });
  } catch (err) {
    console.error("changePassword error:", err);
    res.status(500).json({ message: "Error interno" });
  }
};

// ── Aprobar o rechazar registro de profesional (solo admin) ───────────────
exports.reviewProfessional = async (req, res) => {
  try {
    if (!req.user || req.user.role !== "admin") {
      return res.status(403).json({ ok: false, error: "Solo administradores" });
    }

    const { professional_id }  = req.params;
    const { action, reason }   = req.body;

    if (!["approve", "reject"].includes(action)) {
      return res.status(400).json({ ok: false, error: "Accion invalida: approve o reject" });
    }
    if (action === "reject" && !reason) {
      return res.status(400).json({ ok: false, error: "Debes indicar el motivo del rechazo" });
    }

    const profRes = await pool.query(
      `SELECT id, name, email, role, push_token, registration_status FROM users WHERE id=$1`,
      [professional_id]
    );
    const prof = profRes.rows[0];
    if (!prof) return res.status(404).json({ ok: false, error: "Profesional no encontrado" });
    if (!PROFESSIONAL_ROLES.includes(prof.role)) {
      return res.status(400).json({ ok: false, error: "El usuario no es un profesional" });
    }

    if (action === "approve") {
      await pool.query(
        `UPDATE users
         SET is_active=true, registration_status='approved',
             registration_rejection_reason=NULL, registration_reviewed_at=NOW()
         WHERE id=$1`,
        [professional_id]
      );

      if (prof.push_token) {
        await fetch("https://exp.host/--/api/v2/push/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify([{
            to:        prof.push_token,
            title:     "✅ Registro aprobado",
            body:      "Tu cuenta ha sido aprobada. Ya puedes recibir y aceptar servicios en StyleApp.",
            sound:     "default",
            priority:  "high",
            channelId: "styleapp-urgent",
          }]),
        });
      }

      sendEmail("sendApprovalEmail", { name: prof.name, email: prof.email, role: prof.role });
      return res.json({ ok: true, message: `Cuenta de ${prof.name} aprobada exitosamente.` });

    } else {
      await pool.query(
        `UPDATE users
         SET is_active=false, registration_status='rejected',
             registration_rejection_reason=$1, registration_reviewed_at=NOW()
         WHERE id=$2`,
        [reason, professional_id]
      );

      if (prof.push_token) {
        await fetch("https://exp.host/--/api/v2/push/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify([{
            to:        prof.push_token,
            title:     "❌ Registro rechazado",
            body:      `Tu registro fue rechazado. Motivo: ${reason}`,
            sound:     "default",
            priority:  "high",
            channelId: "styleapp-urgent",
          }]),
        });
      }

      sendEmail("sendRejectionEmail", { name: prof.name, email: prof.email, role: prof.role, reason });
      return res.json({ ok: true, message: `Registro de ${prof.name} rechazado.` });
    }
  } catch (err) {
    console.error("REVIEW PROFESSIONAL ERROR:", err);
    return res.status(500).json({ ok: false, error: err.message });
  }
};

// ── Listar profesionales pendientes de revisión (solo admin) ──────────────
exports.getPendingProfessionals = async (req, res) => {
  try {
    if (!req.user || req.user.role !== "admin") {
      return res.status(403).json({ ok: false, error: "Solo administradores" });
    }

    const result = await pool.query(
      `SELECT id, name, email, role, phone, document_type, document_number,
              id_front, id_back, diploma, antecedentes_doc, profile_photo,
              created_at, registration_status
       FROM users
       WHERE role IN ('barber','estilista')
         AND registration_status = 'pending'
       ORDER BY created_at ASC`
    );

    return res.json({ ok: true, data: result.rows });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};

// ── Verificar token y retornar usuario actual ─────────────────────────────
exports.me = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "No autorizado" });
    const result = await pool.query(
      `SELECT id, email, role, gender, name, profile_photo,
              rating, phone, address, city, neighborhood,
              is_active, registration_status
       FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: "Usuario no encontrado" });
    return res.json({ user: result.rows[0] });
  } catch (err) {
    return res.status(500).json({ error: "Error interno" });
  }
};

// ── Estadísticas del profesional ──────────────────────────────────────────
exports.professionalStats = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ ok: false, error: "No autorizado" });
    const result = await pool.query(
      `SELECT
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE status='completed') as completed,
        COUNT(*) FILTER (WHERE status='open') as open,
        COUNT(*) FILTER (WHERE status IN ('accepted','on_route','arrived')) as in_progress,
        COALESCE(SUM(price) FILTER (WHERE status='completed'), 0) as total_earned
       FROM service_request
       WHERE assigned_barber_id = $1`,
      [req.user.id]
    );
    return res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    console.error("professionalStats error:", err);
    return res.status(500).json({ ok: false, error: err.message });
  }
};

// ── Actualizar perfil propio ──────────────────────────────────────────────
// Lista blanca de campos; cualquier otro (role, documento, balance, rating,
// registration_status, etc.) se ignora.
const PROFILE_FIELDS = `id, email, role, gender, name, profile_photo,
              rating, phone, address, city, neighborhood,
              is_active, registration_status`;
const VALID_GENDERS   = ["male", "female"];
const MAX_PHOTO_CHARS = 900 * 1024; // ~900 KB de texto
const MAX_TEXT_FIELD  = 200;
const EMAIL_RE        = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE        = /^\d{7,15}$/;
const DATA_URI_RE     = /^data:image\/(png|jpe?g|webp|gif|heic|heif);base64,/i;
const BASE64_RE       = /^[A-Za-z0-9+/]+={0,2}$/;

exports.updateProfile = async (req, res) => {
  try {
    const body = req.body || {};
    const bad  = (msg) => res.status(400).json({ ok: false, error: msg });
    const has  = (k) => Object.prototype.hasOwnProperty.call(body, k);

    const current = await pool.query(
      `SELECT id, role, email, password FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (current.rowCount === 0) {
      return res.status(404).json({ ok: false, error: "Usuario no encontrado" });
    }
    const me = current.rows[0]; // rol desde la base, no desde el token

    const updates = {};

    if (has("phone")) {
      const phone = String(body.phone ?? "").trim();
      if (!PHONE_RE.test(phone)) return bad("El telefono debe tener solo digitos (7 a 15)");
      updates.phone = phone;
    }

    if (has("gender")) {
      if (!VALID_GENDERS.includes(body.gender)) return bad("gender debe ser male o female");
      updates.gender = body.gender;
    }

    for (const field of ["city", "neighborhood", "address"]) {
      if (!has(field)) continue;
      if (typeof body[field] !== "string") return bad(`${field} debe ser texto`);
      const value = body[field].trim();
      if (value.length > MAX_TEXT_FIELD) return bad(`${field} supera ${MAX_TEXT_FIELD} caracteres`);
      updates[field] = value || null;
    }

    if (has("name")) {
      // Los profesionales no pueden cambiar su nombre (validado por el admin)
      if (me.role !== "client") {
        return res.status(403).json({ ok: false, error: "Solo los clientes pueden cambiar el nombre" });
      }
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (name.length < 2 || name.length > 100) return bad("El nombre debe tener entre 2 y 100 caracteres");
      updates.name = name;
    }

    if (has("profile_photo")) {
      const photo = body.profile_photo;
      if (typeof photo !== "string" || !photo) return bad("profile_photo debe ser texto base64");
      if (photo.length > MAX_PHOTO_CHARS) {
        return res.status(413).json({ ok: false, error: "La foto supera el tamano maximo (~900 KB)" });
      }
      const raw = photo.replace(DATA_URI_RE, "");
      if (raw === photo && photo.startsWith("data:")) return bad("Formato de imagen no soportado");
      if (!BASE64_RE.test(raw)) return bad("profile_photo no es base64 valido");
      updates.profile_photo = photo;
    }

    if (has("email")) {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!EMAIL_RE.test(email) || email.length > 150) return bad("Correo con formato invalido");

      if (email !== String(me.email).toLowerCase()) {
        if (!body.current_password) return bad("Para cambiar el correo envia current_password");
        const okPassword = await bcrypt.compare(String(body.current_password), me.password);
        if (!okPassword) {
          return res.status(403).json({ ok: false, error: "Contrasena actual incorrecta" });
        }
        const taken = await pool.query(
          `SELECT 1 FROM users WHERE LOWER(email) = $1 AND id <> $2`,
          [email, me.id]
        );
        if (taken.rowCount > 0) {
          return res.status(409).json({ ok: false, error: "El correo ya esta registrado" });
        }
        updates.email = email;
      }
    }

    const keys = Object.keys(updates);
    if (keys.length === 0) {
      return bad("No se envio ningun campo valido para actualizar");
    }

    // Las columnas salen de la lista blanca de arriba, nunca del cliente
    const sets   = keys.map((k, i) => `${k} = $${i + 1}`).join(", ");
    const values = keys.map((k) => updates[k]);
    const result = await pool.query(
      `UPDATE users SET ${sets} WHERE id = $${keys.length + 1}
       RETURNING ${PROFILE_FIELDS}`,
      [...values, me.id]
    );

    return res.json({ ok: true, user: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      // Carrera con otro registro usando el mismo correo
      return res.status(409).json({ ok: false, error: "El correo ya esta registrado" });
    }
    console.error("UPDATE PROFILE ERROR:", err);
    return res.status(500).json({ ok: false, error: "Error actualizando perfil" });
  }
};
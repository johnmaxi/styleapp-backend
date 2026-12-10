const db = require('../db/db');

async function findById(id) {
  const result = await db.query(
    `SELECT id, name, email, role, phone, created_at,
            registration_status, rating, rating_count, profile_photo
     FROM users WHERE id = $1`,
    [id]
  );
  return result.rows[0];
}

// ¿El profesional tiene un servicio activo asignado con este cliente?
// Activo = no terminado: se excluyen completed, cancelled y expired.
async function hasActiveServiceWithClient(professionalId, clientId) {
  const result = await db.query(
    `SELECT 1 FROM service_request
     WHERE assigned_barber_id = $1
       AND client_id = $2
       AND status NOT IN ('completed', 'cancelled', 'expired')
     LIMIT 1`,
    [professionalId, clientId]
  );
  return result.rowCount > 0;
}

module.exports = {
  findById,
  hasActiveServiceWithClient
};
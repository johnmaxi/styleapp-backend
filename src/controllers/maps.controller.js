// src/controllers/maps.controller.js
// Proxy de Google Directions API: devuelve la ruta como array de puntos

// Decodifica un "encoded polyline" de Google a [{ latitude, longitude }]
function decodePolyline(encoded) {
  const points = [];
  let index = 0, lat = 0, lng = 0;

  while (index < encoded.length) {
    let shift = 0, result = 0, byte;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);

    shift = 0; result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);

    points.push({ latitude: lat / 1e5, longitude: lng / 1e5 });
  }
  return points;
}

exports.getRoute = async (req, res) => {
  const originLat = parseFloat(req.query.originLat);
  const originLng = parseFloat(req.query.originLng);
  const destLat   = parseFloat(req.query.destLat);
  const destLng   = parseFloat(req.query.destLng);

  const valid =
    Number.isFinite(originLat) && Math.abs(originLat) <= 90 &&
    Number.isFinite(originLng) && Math.abs(originLng) <= 180 &&
    Number.isFinite(destLat)   && Math.abs(destLat)   <= 90 &&
    Number.isFinite(destLng)   && Math.abs(destLng)   <= 180;

  if (!valid) {
    return res.status(400).json({
      ok: false,
      error: "originLat, originLng, destLat y destLng son obligatorios y deben ser coordenadas validas",
    });
  }

  const fallback = [
    { latitude: originLat, longitude: originLng },
    { latitude: destLat,   longitude: destLng },
  ];

  try {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) throw new Error("GOOGLE_MAPS_API_KEY no configurada");

    const params = new URLSearchParams({
      origin:      `${originLat},${originLng}`,
      destination: `${destLat},${destLng}`,
      mode:        "driving",
      key:         apiKey,
    });

    const response = await fetch(
      `https://maps.googleapis.com/maps/api/directions/json?${params}`,
      { signal: AbortSignal.timeout(8000) }
    );
    const data = await response.json();

    const encoded = data.routes?.[0]?.overview_polyline?.points;
    if (!response.ok || data.status !== "OK" || !encoded) {
      throw new Error(`Directions API: ${data.status || response.status} ${data.error_message || ""}`.trim());
    }

    const points = decodePolyline(encoded);
    if (points.length < 2) throw new Error("Directions API: polyline vacia");

    return res.json({ ok: true, data: points, source: "google" });
  } catch (err) {
    console.warn("MAPS ROUTE fallback:", err.message);
    return res.json({ ok: true, data: fallback, source: "fallback" });
  }
};

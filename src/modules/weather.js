// src/modules/weather.js

// Ambil URL dari .env lu
const WEATHER_BASE = import.meta.env.VITE_WEATHER_API_URL;
const GEO_BASE = import.meta.env.VITE_GEO_API_URL;

// 🔥 Helper ini WAJIB ada di sini biar gak ReferenceError
const mapWmoToWeather = (code) => {
  const weatherMap = {
    0: { desc: "Cerah", icon: "fa-sun text-warning" },
    1: { desc: "Cerah Berawan", icon: "fa-cloud-sun text-warning" },
    2: { desc: "Berawan sebagian", icon: "fa-cloud-sun text-muted" },
    3: { desc: "Berawan", icon: "fa-cloud text-muted" },
    45: { desc: "Berkabut", icon: "fa-smog text-muted" },
    61: { desc: "Hujan Ringan", icon: "fa-cloud-showers-heavy text-primary" },
    80: { desc: "Hujan Deras", icon: "fa-cloud-showers-water text-primary" },
    95: { desc: "Badai Petir", icon: "fa-cloud-bolt text-primary" },
  };
  return weatherMap[code] || { desc: "Berawan", icon: "fa-cloud text-muted" };
};

export const fetchWeatherAuto = async (lat, lon) => {
  // Geocoding dan cuaca sama-sama hanya butuh koordinat, jadi jalan
  // paralel. Kegagalan geocoding tidak menggagalkan cuaca.
  const geoPromise = fetch(`${GEO_BASE}?lat=${lat}&lon=${lon}&format=json`)
    .then(async (res) => {
      if (!res.ok) return "Lokasi Anda";
      const geoData = await res.json();
      const address = geoData?.address || {};
      return address.city_district || address.city || address.village || "Lokasi Anda";
    })
    .catch(() => "Lokasi Anda");
  const weatherPromise = fetch(`${WEATHER_BASE}?latitude=${lat}&longitude=${lon}&current_weather=true&timezone=auto`)
    .then(async (res) => {
      if (!res.ok) throw new Error("Gagal ambil data cuaca");
      const data = await res.json();
      const current = data?.current_weather;
      if (!current || !Number.isFinite(current.temperature)) {
        throw new Error("Data cuaca tidak lengkap");
      }
      return current;
    });

  try {
    const [areaName, current] = await Promise.all([geoPromise, weatherPromise]);
    const weatherInfo = mapWmoToWeather(current.weathercode);
    return {
      temp: Math.round(current.temperature),
      desc: weatherInfo.desc,
      iconClass: weatherInfo.icon,
      area: areaName
    };
  } catch (error) {
    console.error("Weather Service Error:", error);
    return null;
  }
};

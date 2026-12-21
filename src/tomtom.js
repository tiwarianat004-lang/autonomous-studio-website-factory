const CATEGORY_QUERY = {
  Cafe: 'cafe',
  Restaurant: 'restaurant',
  Bakery: 'bakery',
  Salon: 'hairdresser',
  Gym: 'gym',
  Mechanic: 'car repair',
  Hotel: 'hotel',
  Florist: 'florist',
  Boutique: 'clothing store',
  Other: 'shop'
};

function safeText(value, max = 220) {
  return String(value || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max);
}

function safeWebsite(value) {
  const input = safeText(value, 500);
  if (!input) return '';
  try {
    const url = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : '';
  } catch {
    return '';
  }
}

async function tomtomJson(url) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(
      response.status === 401 || response.status === 403
        ? 'TomTom rejected the API key. Check that the key is valid and the Search API is enabled for it.'
        : response.status === 429
          ? 'TomTom rate limit reached. Wait briefly before searching again.'
          : 'TomTom search is temporarily unavailable (HTTP ' + response.status + ').'
    );
    error.statusCode = response.status === 401 || response.status === 403 ? 502 : (response.status === 429 ? 429 : 502);
    throw error;
  }
  return data;
}

export async function searchTomTomBusinesses({ city, country, category }) {
  const key = process.env.TOMTOM_API_KEY;
  if (!key) {
    const error = new Error('TomTom is not configured. Add TOMTOM_API_KEY to the Vercel Production environment and redeploy.');
    error.statusCode = 503;
    throw error;
  }

  const locationQuery = city + ', ' + country;
  const geocodeUrl = new URL(
    'https://api.tomtom.com/search/2/geocode/' + encodeURIComponent(locationQuery) + '.json'
  );
  geocodeUrl.searchParams.set('key', key);
  geocodeUrl.searchParams.set('limit', '1');
  const geocoded = await tomtomJson(geocodeUrl.toString());
  const place = geocoded.results?.[0];
  const lat = Number(place?.position?.lat);
  const lon = Number(place?.position?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    const error = new Error('TomTom could not locate that city. Check the city and country spelling.');
    error.statusCode = 404;
    throw error;
  }

  const query = CATEGORY_QUERY[category] || CATEGORY_QUERY.Other;
  const poiUrl = new URL(
    'https://api.tomtom.com/search/2/poiSearch/' + encodeURIComponent(query) + '.json'
  );
  poiUrl.searchParams.set('key', key);
  poiUrl.searchParams.set('lat', String(lat));
  poiUrl.searchParams.set('lon', String(lon));
  poiUrl.searchParams.set('radius', '5000');
  poiUrl.searchParams.set('limit', '24');

  const poiData = await tomtomJson(poiUrl.toString());
  const seen = new Set();
  const results = (poiData.results || []).map(item => {
    const poi = item.poi || {};
    const address = item.address || {};
    const position = item.position || {};
    const resultLat = Number(position.lat);
    const resultLon = Number(position.lon);
    const id = safeText(item.id, 160);
    const name = safeText(poi.name, 120);
    const websiteUrl = safeWebsite(poi.url || '');
    const fullAddress = safeText(
      address.freeformAddress ||
      [address.streetNumber, address.streetName, address.municipality, address.countrySubdivision, address.country]
        .filter(Boolean).join(', '),
      220
    );
    if (!name || (id && seen.has(id))) return null;
    if (id) seen.add(id);
    const hasCoordinates = Number.isFinite(resultLat) && Number.isFinite(resultLon);
    const mapLink = hasCoordinates
      ? 'https://www.openstreetmap.org/?mlat=' + resultLat + '&mlon=' + resultLon + '#map=17/' + resultLat + '/' + resultLon
      : '';
    return {
      tomtomId: id,
      name,
      category,
      city,
      country,
      address: fullAddress,
      email: '',
      phone: safeText(poi.phone, 60),
      websiteUrl,
      websiteStatus: websiteUrl ? 'website_listed' : 'not_listed_in_tomtom',
      lat: hasCoordinates ? resultLat : lat,
      lon: hasCoordinates ? resultLon : lon,
      sourceUrl: mapLink,
      source: 'TomTom Search API',
      sourceLicense: 'TomTom',
      attribution: '© TomTom'
    };
  }).filter(Boolean).slice(0, 24);

  const deltaLat = 0.045;
  const deltaLon = 0.06;
  const bbox = [lon - deltaLon, lat - deltaLat, lon + deltaLon, lat + deltaLat].join('%2C');
  const mapUrl = 'https://www.openstreetmap.org/export/embed.html?bbox=' + bbox +
    '&layer=mapnik&marker=' + lat + '%2C' + lon;

  return {
    results,
    location: safeText(place.address?.freeformAddress || locationQuery, 240),
    mapUrl,
    attribution: 'Place search: © TomTom. Map display: © OpenStreetMap contributors.',
    note: 'A missing website URL in a TomTom result is not proof that the business has no website. Verify the official web presence before outreach.'
  };
}

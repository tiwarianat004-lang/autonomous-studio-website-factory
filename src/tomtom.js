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

export async function searchTomTomBusinesses({ city, country, category, filters = {} }) {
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
  poiUrl.searchParams.set('radius', '8000');
  poiUrl.searchParams.set('limit', '100');

  const poiData = await tomtomJson(poiUrl.toString());
  const seen = new Set();
  const allResults = (poiData.results || []).map(item => {
    const poi = item.poi || {};
    const address = item.address || {};
    const position = item.position || {};
    const resultLat = Number(position.lat);
    const resultLon = Number(position.lon);
    const id = safeText(item.id, 160);
    const name = safeText(poi.name, 120);
    const listed = safeWebsite(poi.url || '');
    const profile = listed && /(^|\.)(instagram|facebook|tiktok|linkedin|x|twitter|youtube)\.com$/i.test(new URL(listed).hostname);
    const websiteUrl = profile ? '' : listed;
    const phone = safeText(poi.phone, 60);
    const brandNames = Array.isArray(poi.brands) ? poi.brands.map(brand => safeText(brand?.name, 80)).filter(Boolean).slice(0, 5) : [];
    const knownChain = /^(starbucks|costa(?: coffee)?|caff[eè] nero|pret a manger|greggs|tim hortons|dunkin(?:'|’)?(?: donuts)?|mcdonald'?s|kfc|burger king|subway|pizza hut|domino'?s|papa john'?s|five guys|itsu|wagamama|nando'?s|cafe coffee day|barista|blue tokai|third wave coffee)(?:\b|$)/i.test(name);
    const isBranded = brandNames.length > 0 || knownChain;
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
      phone,
      socialLinks: profile ? [listed] : [],
      brandNames,
      isBranded,
      websiteUrl,
      websiteStatus: websiteUrl ? 'website_listed' : 'not_listed_in_tomtom',
      websiteEvidence: websiteUrl ? 'TomTom returned a website URL; verify it is the official site.' : 'TomTom did not return a website URL; this is not proof that no website exists.',
      lat: hasCoordinates ? resultLat : lat,
      lon: hasCoordinates ? resultLon : lon,
      sourceUrl: mapLink,
      source: 'TomTom Search API',
      sourceLicense: 'TomTom',
      attribution: '© TomTom'
    };
  }).filter(Boolean);

  const onlyNoWebsite = filters.noWebsiteOnly !== false;
  const requireContact = filters.requireContact !== false;
  const excludeBrands = filters.excludeBrands !== false;
  const results = allResults
    .filter(item => !onlyNoWebsite || !item.websiteUrl)
    .filter(item => !requireContact || Boolean(item.phone || item.email || item.socialLinks.length))
    .filter(item => !excludeBrands || !item.isBranded)
    .slice(0, 40);

  const deltaLat = 0.045;
  const deltaLon = 0.06;
  const bbox = [lon - deltaLon, lat - deltaLat, lon + deltaLon, lat + deltaLat].join('%2C');
  const mapUrl = 'https://www.openstreetmap.org/export/embed.html?bbox=' + bbox +
    '&layer=mapnik&marker=' + lat + '%2C' + lon;

  return {
    results,
    location: safeText(place.address?.freeformAddress || locationQuery, 240),
    rawResultCount: allResults.length,
    matchedCount: results.length,
    filtersApplied: { noWebsiteOnly: onlyNoWebsite, requireContact, excludeBrands },
    mapUrl,
    attribution: 'Place search: © TomTom. Map display: © OpenStreetMap contributors.',
    note: 'Results show businesses for which TomTom did not return a website URL. This does not prove the business has no website. Verify the official web presence before outreach. Standard TomTom Search returns phone and website fields when available; email and social profiles are not included in this search response.'
  };
}

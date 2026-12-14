// Streaming apps you can pin as favourites. Some apps have a different ID depending on the TV's year;
// we list every ID we know and the TV is asked which one it has installed.
// Others can be added in Settings by ID (see README, "Adding other apps"), or from the TV's own app list
// on 2016–2019 TVs. IDs here come from community lists (homebridge-samsung-tizen and samsungctl issues):
// newer TVs tend to use the later IDs.

export const KNOWN_APPS = [
  { key: 'netflix', name: 'Netflix', color: '#e50914', appIds: ['3201907018807', '11101200001'] },
  { key: 'disney', name: 'Disney+', color: '#113ccf', appIds: ['3201901017640', '3202009021709', '3202204027038'] },
  { key: 'youtube', name: 'YouTube', color: '#ff0000', appIds: ['111299001912'] },
  { key: 'youtubekids', name: 'YouTube Kids', color: '#e62117', appIds: ['3201611010983'] },
  { key: 'prime', name: 'Prime Video', color: '#00a8e1', appIds: ['3201910019365', '3201512006785'] },
  { key: 'appletv', name: 'Apple TV', color: '#333333', appIds: ['3201807016597'] },
  { key: 'plex', name: 'Plex', color: '#e5a00d', appIds: ['3201512006963'] },
  { key: 'spotify', name: 'Spotify', color: '#1db954', appIds: ['3201606009684'] },
];

export const DEFAULT_FAVOURITES = ['netflix', 'disney'];

/** A TV's favourites as full app objects ({ key, name, color, appIds }). */
export function favouritesFor(tv) {
  return (tv.favourites || DEFAULT_FAVOURITES)
    .map((f) => (typeof f === 'string' ? KNOWN_APPS.find((a) => a.key === f) : f))
    .filter(Boolean);
}

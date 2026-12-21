export const STRINGS = {
  uk: {
    title: 'PolitDS',
    subtitle: 'Інтерактивна карта',
    allAlliances: 'Усі країни',
    alliance: 'Альянс',
    population: 'Населення',
    gdp: 'ВВП',
    salary: 'Середня зарплата',
    tax: 'Середній податок на фізособу',
    player: 'Гравець',
    npc: 'Вільна (NPC)',
    owner: 'Належить',
    controller: 'Контролює',
    occupied: 'Окупована територія',
    puppetOf: 'Сюзерен',
    sector: 'Район',
    region: 'Область',
    noData: 'немає даних',
    close: 'Закрити',
    loading: 'Завантаження карти…',
    musd: 'млн $',
    people: 'осіб',
    mapType: 'Тип карти',
    typePolitical: 'Політична',
    typeRelief: 'Рельєф',
    typeSatellite: 'Супутник',
    roads: 'Дороги',
    roadsHint: 'Показати або сховати дороги',
  },
  en: {
    title: 'PolitDS',
    subtitle: 'Interactive map',
    allAlliances: 'All countries',
    alliance: 'Alliance',
    population: 'Population',
    gdp: 'GDP',
    salary: 'Average salary',
    tax: 'Average personal tax',
    player: 'Player',
    npc: 'Free (NPC)',
    owner: 'Belongs to',
    controller: 'Controlled by',
    occupied: 'Occupied territory',
    puppetOf: 'Overlord',
    sector: 'District',
    region: 'Region',
    noData: 'no data',
    close: 'Close',
    loading: 'Loading map…',
    musd: 'M $',
    people: 'people',
    mapType: 'Map type',
    typePolitical: 'Political',
    typeRelief: 'Terrain',
    typeSatellite: 'Satellite',
    roads: 'Roads',
    roadsHint: 'Show or hide roads',
  },
};

export function loadLang() {
  try {
    const saved = localStorage.getItem('lang');
    if (saved === 'uk' || saved === 'en') return saved;
  } catch {}
  return 'uk';
}

export function saveLang(lang) {
  try {
    localStorage.setItem('lang', lang);
  } catch {}
}

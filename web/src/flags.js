// Built-in country flags (flag-icons, MIT). A flag_url set by an admin always wins.
const FLAGS = import.meta.glob('/node_modules/flag-icons/flags/4x3/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
});

const byIso2 = {};
for (const [path, url] of Object.entries(FLAGS)) {
  byIso2[path.split('/').pop().replace('.svg', '')] = url;
}

export function builtInFlag(country) {
  const iso2 = country?.iso2?.toLowerCase();
  return (iso2 && byIso2[iso2]) || null;
}

export function flagUrl(country) {
  if (!country) return null;
  // a path on someone's own computer (file://) can never load in a web page
  if (country.flag_url && !/^file:/i.test(country.flag_url)) return country.flag_url;
  return builtInFlag(country);
}

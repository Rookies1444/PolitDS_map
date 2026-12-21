import { useEffect, useState } from 'react';
import { flagUrl, builtInFlag } from './flags.js';

/**
 * A country's flag. If the admin's picture cannot be loaded (wrong link, a file:// path from someone's
 * computer, a deleted image), it falls back to the built-in flag, then to a square in the country's colour.
 */
export default function Flag({ country, className = '' }) {
  const [broken, setBroken] = useState(false);
  const own = flagUrl(country);
  useEffect(() => setBroken(false), [own]);
  const src = broken ? builtInFlag(country) : own;
  if (!src || (broken && src === own)) {
    return <span className={`${className} swatch`} style={{ background: country?.color ?? '#888' }} />;
  }
  return <img className={className} src={src} alt="" onError={() => setBroken(true)} />;
}

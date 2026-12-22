// "Support the developer": a link to the author's monobank jar, and the same link as a QR code for computers.
// The QR picture is made from JAR_URL; if the link changes, QR has to be made again
// (python: segno.make(url, error='m'), one "M x y h width v1 h-width z" per run of dark cells).
const JAR_URL = 'https://send.monobank.ua/jar/B3Q74mdjn';
const QR_SIZE = 29;
const QR = 'M0 0h7v1h-7zM12 0h4v1h-4zM19 0h1v1h-1zM22 0h7v1h-7zM0 1h1v1h-1zM6 1h1v1h-1zM11 1h1v1h-1zM13 1h1v1h-1zM15 1h4v1h-4zM22 1h1v1h-1zM28 1h1v1h-1zM0 2h1v1h-1zM2 2h3v1h-3zM6 2h1v1h-1zM10 2h2v1h-2zM17 2h1v1h-1zM19 2h2v1h-2zM22 2h1v1h-1zM24 2h3v1h-3zM28 2h1v1h-1zM0 3h1v1h-1zM2 3h3v1h-3zM6 3h1v1h-1zM10 3h1v1h-1zM12 3h1v1h-1zM14 3h2v1h-2zM18 3h1v1h-1zM22 3h1v1h-1zM24 3h3v1h-3zM28 3h1v1h-1zM0 4h1v1h-1zM2 4h3v1h-3zM6 4h1v1h-1zM9 4h3v1h-3zM14 4h3v1h-3zM18 4h1v1h-1zM20 4h1v1h-1zM22 4h1v1h-1zM24 4h3v1h-3zM28 4h1v1h-1zM0 5h1v1h-1zM6 5h1v1h-1zM8 5h2v1h-2zM12 5h1v1h-1zM15 5h2v1h-2zM19 5h1v1h-1zM22 5h1v1h-1zM28 5h1v1h-1zM0 6h7v1h-7zM8 6h1v1h-1zM10 6h1v1h-1zM12 6h1v1h-1zM14 6h1v1h-1zM16 6h1v1h-1zM18 6h1v1h-1zM20 6h1v1h-1zM22 6h7v1h-7zM9 7h1v1h-1zM12 7h1v1h-1zM15 7h1v1h-1zM17 7h3v1h-3zM0 8h1v1h-1zM3 8h1v1h-1zM5 8h2v1h-2zM8 8h1v1h-1zM10 8h1v1h-1zM15 8h2v1h-2zM18 8h2v1h-2zM21 8h1v1h-1zM23 8h1v1h-1zM1 9h2v1h-2zM5 9h1v1h-1zM7 9h2v1h-2zM10 9h2v1h-2zM13 9h1v1h-1zM16 9h1v1h-1zM20 9h4v1h-4zM25 9h1v1h-1zM28 9h1v1h-1zM2 10h1v1h-1zM4 10h1v1h-1zM6 10h1v1h-1zM9 10h1v1h-1zM11 10h4v1h-4zM17 10h1v1h-1zM19 10h4v1h-4zM24 10h4v1h-4zM1 11h2v1h-2zM4 11h1v1h-1zM7 11h4v1h-4zM12 11h5v1h-5zM18 11h1v1h-1zM21 11h3v1h-3zM26 11h2v1h-2zM0 12h1v1h-1zM3 12h2v1h-2zM6 12h1v1h-1zM9 12h1v1h-1zM12 12h1v1h-1zM14 12h1v1h-1zM17 12h1v1h-1zM19 12h4v1h-4zM25 12h1v1h-1zM27 12h2v1h-2zM1 13h2v1h-2zM4 13h2v1h-2zM8 13h2v1h-2zM13 13h1v1h-1zM16 13h1v1h-1zM19 13h3v1h-3zM2 14h1v1h-1zM4 14h4v1h-4zM9 14h1v1h-1zM11 14h1v1h-1zM13 14h2v1h-2zM18 14h1v1h-1zM20 14h2v1h-2zM23 14h1v1h-1zM25 14h4v1h-4zM1 15h1v1h-1zM3 15h3v1h-3zM7 15h1v1h-1zM9 15h2v1h-2zM12 15h1v1h-1zM16 15h2v1h-2zM19 15h1v1h-1zM24 15h2v1h-2zM27 15h1v1h-1zM0 16h3v1h-3zM4 16h3v1h-3zM8 16h4v1h-4zM13 16h1v1h-1zM16 16h2v1h-2zM19 16h3v1h-3zM27 16h1v1h-1zM1 17h1v1h-1zM7 17h1v1h-1zM10 17h1v1h-1zM12 17h3v1h-3zM21 17h3v1h-3zM25 17h1v1h-1zM28 17h1v1h-1zM0 18h1v1h-1zM2 18h2v1h-2zM5 18h4v1h-4zM14 18h1v1h-1zM18 18h1v1h-1zM20 18h2v1h-2zM23 18h2v1h-2zM27 18h2v1h-2zM2 19h1v1h-1zM4 19h1v1h-1zM7 19h1v1h-1zM9 19h1v1h-1zM11 19h2v1h-2zM14 19h6v1h-6zM27 19h2v1h-2zM0 20h1v1h-1zM6 20h1v1h-1zM9 20h1v1h-1zM11 20h1v1h-1zM20 20h5v1h-5zM26 20h1v1h-1zM8 21h2v1h-2zM12 21h1v1h-1zM14 21h7v1h-7zM24 21h1v1h-1zM26 21h3v1h-3zM0 22h7v1h-7zM16 22h3v1h-3zM20 22h1v1h-1zM22 22h1v1h-1zM24 22h1v1h-1zM27 22h1v1h-1zM0 23h1v1h-1zM6 23h1v1h-1zM8 23h2v1h-2zM11 23h2v1h-2zM14 23h1v1h-1zM20 23h1v1h-1zM24 23h5v1h-5zM0 24h1v1h-1zM2 24h3v1h-3zM6 24h1v1h-1zM9 24h1v1h-1zM11 24h2v1h-2zM17 24h2v1h-2zM20 24h5v1h-5zM27 24h2v1h-2zM0 25h1v1h-1zM2 25h3v1h-3zM6 25h1v1h-1zM8 25h2v1h-2zM11 25h3v1h-3zM16 25h1v1h-1zM19 25h2v1h-2zM22 25h6v1h-6zM0 26h1v1h-1zM2 26h3v1h-3zM6 26h1v1h-1zM11 26h1v1h-1zM14 26h1v1h-1zM16 26h1v1h-1zM19 26h2v1h-2zM24 26h3v1h-3zM28 26h1v1h-1zM0 27h1v1h-1zM6 27h1v1h-1zM9 27h4v1h-4zM14 27h1v1h-1zM17 27h4v1h-4zM22 27h1v1h-1zM24 27h1v1h-1zM27 27h1v1h-1zM0 28h7v1h-7zM8 28h2v1h-2zM11 28h2v1h-2zM20 28h1v1h-1zM22 28h1v1h-1zM24 28h1v1h-1zM27 28h1v1h-1z';

export default function Support({ t }) {
  return (
    <div className="menu support-menu">
      <strong>{t.support}</strong>
      <p>{t.supportText}</p>
      <div className="qr">
        <svg viewBox={`-3 -3 ${QR_SIZE + 6} ${QR_SIZE + 6}`} role="img" aria-label={t.supportQr} shapeRendering="crispEdges">
          <path d={QR} fill="#000" />
        </svg>
        <span>{t.supportQr}</span>
      </div>
      <a href={JAR_URL} target="_blank" rel="noopener noreferrer">{t.supportOpen}</a>
    </div>
  );
}

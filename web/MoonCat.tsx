/** A tiny texture drawn on a 64 × 36 grid. No external art or runtime requests. */
export function MoonCat() {
  return <svg className="moon-cat" viewBox="0 0 64 36" aria-hidden="true" shapeRendering="crispEdges">
    <defs>
      <linearGradient id="moonlight" x1="0" x2="0" y1="0" y2="1">
        <stop stopColor="#fff4dd"/>
        <stop offset=".48" stopColor="#ddbcff"/>
        <stop offset="1" stopColor="#9361e8"/>
      </linearGradient>
    </defs>
    <g fill="#9273dd">
      <path d="M5 15h1v1H5zM17 7h1v1h-1zM14 23h1v1h-1zM51 18h1v1h-1zM56 10h1v1h-1zM45 5h1v1h-1zM58 25h1v1h-1z"/>
      <path d="M1 22h8v1H1zM9 21h4v1H9zM48 26h6v1h-6zM55 27h7v1h-7z" opacity=".45"/>
    </g>
    <path fill="url(#moonlight)" d="M28 2h8v1h3v1h2v2h2v2h2v3h1v3h1v6h-1v3h-1v2h-2v2h-2v2H23v-2h-2v-2h-2v-2h-1v-3h-1v-6h1v-3h1V8h2V6h2V4h2V3h3z"/>
    <path fill="#b38be9" opacity=".54" d="M24 8h4v2h-2v2h-3V9h1zM29 6h2v2h-2zM20 15h2v2h-2zM40 19h5v2h-2v1h-4v-2h1z"/>
    <path fill="#fff5c3" d="M49 4h1v3h1v1h2v1h-2v1h-1v3h-1v-3h-1V9h-2V8h2V7h1zM10 10h1v2h2v1h-2v2h-1v-2H8v-1h2zM53 19h1v2h2v1h-2v2h-1v-2h-2v-1h2z"/>
    <path fill="#18142b" d="M26 30v-4h1v-2h1v-2h1v-1h-1v-1h-1v-2h-1v-7h1v1h1v1h1v1h6v-1h1v-1h1v-1h1v7h-1v2h-1v1h-1v1h1v2h1v2h1v4z"/>
    <path fill="#49336e" d="M26 12h1v6h-1zM27 18h1v2h-1zM28 20h1v1h-1zM28 22h1v2h-1zM27 24h1v2h-1zM26 26h1v2h-1zM37 12h1v6h-1zM36 18h1v2h-1zM35 20h1v1h-1zM35 22h1v2h-1zM36 24h1v2h-1zM37 26h1v2h-1z"/>
    <path fill="#b595ff" d="M18 29h28v1H18zM14 30h4v1h-4zM46 30h4v1h-4zM19 32h7v1h-7zM38 32h5v1h-5z"/>
    <path fill="#8058cf" d="M23 30h18v1H23zM27 31h3v2h-3zM28 33h3v1h-3zM31 34h6v1h-6zM37 33h1v1h-1z"/>
  </svg>
}

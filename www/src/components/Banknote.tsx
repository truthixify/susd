import { useId } from "react";
const curves = Array.from({ length: 28 }, (_, i) => {
  const points = Array.from({ length: 481 }, (_, j) => {
    const t = (j * Math.PI) / 240;
    const r =
      49 +
      10 * Math.cos(16 * t + i * 0.14) +
      5 * Math.cos(8 * t - i * 0.12) +
      i * 0.55;
    return (
      (j ? "L" : "M") +
      (r * Math.cos(t)).toFixed(2) +
      " " +
      (r * Math.sin(t)).toFixed(2)
    );
  });
  return points.join("") + "Z";
});
export function Banknote({ denomination }: { denomination: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg
      className="banknote"
      viewBox="0 0 420 200"
      role="img"
      aria-label={denomination + " SUSD testnet banknote illustration"}
    >
      <defs>
        <pattern
          id={id + "h"}
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
        >
          <path
            d="m-1 1 2-2m-1 7 6-6m-1 7 2-2"
            fill="none"
            stroke="currentColor"
            opacity=".21"
            strokeWidth=".7"
          />
        </pattern>
        <clipPath id={id + "c"}>
          <rect x="2" y="2" width="416" height="196" rx="2" />
        </clipPath>
      </defs>
      <rect
        className="note-paper"
        x="1"
        y="1"
        width="418"
        height="198"
        rx="2"
      />
      <g clipPath={"url(#" + id + "c)"}>
        <rect width="420" height="200" fill={"url(#" + id + "h)"} />
        <g fill="none" stroke="currentColor" strokeWidth=".64">
          {[
            [-5, 4, 0.84],
            [418, 195, 0.84],
            [315, 99, 1],
          ].map(([x, y, scale]) => (
            <g key={x} transform={`translate(${x} ${y}) scale(${scale})`}>
              {curves.map((d, i) => (
                <path key={i} d={d} />
              ))}
            </g>
          ))}
        </g>
        <g fill="none" stroke="currentColor">
          <rect x="8" y="8" width="404" height="184" />
          <rect x="11" y="11" width="398" height="178" strokeWidth=".6" />
          <path d="M23 42h182m-182 110h182" strokeWidth=".6" />
        </g>
        <g fill="currentColor" fontFamily="JetBrains Mono, monospace">
          <text x="26" y="34" fontSize="9" letterSpacing="2.5">
            SAPA USD TREASURY
          </text>
          <text x="23" y="112" className="face-value">
            {denomination}
          </text>
          <text x="27" y="137" fontSize="12" letterSpacing="4">
            SAPA DOLLARS
          </text>
          <text x="26" y="176" fontSize="8" letterSpacing="2">
            PUDGE TESTNET · SUSD
          </text>
          <text
            x="313"
            y="102"
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize="38"
            fontFamily="Space Grotesk"
            fontWeight="700"
          >
            S
          </text>
        </g>
        <path d="M317 77l-5 46" stroke="currentColor" strokeWidth="2" />
      </g>
    </svg>
  );
}

/** Small Cinderhash signature for whoever opens the devtools console. */
const ART = String.raw`
        ,
       /(  ,
      ( )\ )      Cinderhash Network
     (  ,' ) )    no telemetry · nothing collected · nothing stored
      \  '' /     built by Cinderhash  →  https://github.com/celtekli-dev/cinderhash-network
       '---'
`;

let printed = false;

export function printSignature(): void {
  if (printed) return;
  printed = true;
  console.log(`%c${ART}`, "color:#ff6a3d;font-family:'JetBrains Mono Variable',monospace;font-size:11px");
}

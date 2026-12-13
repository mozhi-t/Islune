import { useEffect, useEffectEvent, useState, type CSSProperties } from 'react';
import '@islune/ui/recipes/storage-digits.css';

export function StorageDigits({ value, frames }: { value: string; frames?: readonly string[] }) {
  const integerLength = value.split('.')[0].replace(/\D/g, '').length;
  const frameDigits = frames?.map((frame) => {
    const [integer, fraction = ''] = frame.split('.');
    return integer.replace(/\D/g, '').padStart(integerLength, ' ').slice(-integerLength) + fraction;
  });
  let digitIndex = 0;
  return (
    <span className="storage-rolling-value" aria-hidden="true">
      {[...value].map((character, index) => {
        if (!/\d/.test(character)) return <span key={index}>{character}</span>;
        const column = digitIndex++;
        const upwards = (integerLength - column - 1) % 2 === 0;
        const digit = Number(character);
        const characters = frameDigits
          ? frameDigits.map((digits) => digits[column] ?? ' ')
          : Array.from({ length: 5 }, (_, step) => String((10 + digit - 4 + step) % 10));
        const glyphs = characters.flatMap((glyph, step) =>
          glyph === characters[step - 1] ? [] : [{ glyph, step }],
        );
        const rolling = glyphs.length > 1;
        return (
          <span
            className="storage-digit"
            data-up={upwards || undefined}
            key={rolling ? `${index}:${frames?.[0] ?? ''}:${value}` : index}
          >
            {glyphs.map(({ glyph, step }, slot) => (
              <span
                className="storage-digit-glyph"
                key={step}
                data-roll-in={(rolling && slot > 0) || undefined}
                data-roll-out={(rolling && slot < glyphs.length - 1) || undefined}
                style={
                  {
                    '--storage-digit-index': step,
                    '--storage-digit-next-index': rolling ? glyphs[slot + 1]?.step : undefined,
                  } as CSSProperties
                }
              >
                {glyph}
              </span>
            ))}
          </span>
        );
      })}
    </span>
  );
}

export function UpdateDigits({ value }: { value: number }) {
  const [digits, setDigits] = useState({ from: value, to: value });
  const advance = useEffectEvent(() => {
    setDigits((current) => (current.to === value ? current : { from: current.to, to: value }));
  });
  useEffect(() => {
    // Progress events can arrive faster than one roll. Each tick takes the latest value.
    const timer = window.setInterval(() => advance(), 150);
    return () => window.clearInterval(timer);
  }, []);
  const change = digits.to - digits.from;
  // A jump of whole tens still passes through intervening ones digits.
  const crossesDigitCycle = change !== 0 && change % 10 === 0;
  const frames = crossesDigitCycle
    ? [digits.from, digits.to - Math.sign(change), digits.to]
    : [digits.from, digits.to];
  return (
    <span className="official-update-rolling" data-cycle={crossesDigitCycle || undefined}>
      <StorageDigits value={String(digits.to)} frames={frames.map(String)} />
    </span>
  );
}

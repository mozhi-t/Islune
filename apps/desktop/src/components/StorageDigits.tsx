import type { CSSProperties } from 'react';
import '@islune/ui/recipes/storage-digits.css';

export function StorageDigits({ value, frames }: { value: string; frames?: readonly string[] }) {
  let position = value.split('.')[0].replace(/\D/g, '').length - 1;
  return (
    <span className="storage-rolling-value" aria-hidden="true">
      {[...value].map((character, index) => {
        if (!/\d/.test(character)) return <span key={index}>{character}</span>;
        const upwards = position-- % 2 === 0;
        const digit = Number(character);
        const glyphs = frames
          ? frames.map((frame) => frame.padStart(value.length, ' ')[index])
          : Array.from({ length: 5 }, (_, step) => (10 + digit - 4 + step) % 10);
        const moving = glyphs.some((glyph) => glyph !== character);
        return (
          <span
            className="storage-digit"
            data-up={upwards || undefined}
            key={frames ? `${value.length - index}:${character}` : index}
          >
            {(moving ? glyphs : [character]).map((glyph, step) => (
              <span
                className="storage-digit-glyph"
                key={step}
                style={{ '--storage-digit-index': step } as CSSProperties}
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

import { useState } from 'react';
import '@islune/ui/recipes/rolling-digit.css';

/** Keep the position mounted and replace only its glyph when the value changes. */
export function RollingDigit({ value }: { value: string }) {
  const [pair, setPair] = useState({ current: value, previous: '' });
  if (pair.current !== value) setPair({ current: value, previous: pair.current });
  return (
    <i className="rolling-digit" key={value} data-previous={pair.previous || undefined}>
      {value}
    </i>
  );
}

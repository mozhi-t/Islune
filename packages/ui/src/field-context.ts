import { createContext } from 'react';

export const FieldLabelContext = createContext<string | undefined>(undefined);
export const FieldVariantContext = createContext<'primary' | 'secondary'>('primary');

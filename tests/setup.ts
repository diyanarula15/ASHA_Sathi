import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { STORAGE_KEY } from '../src/services/persistence/localRepository';

beforeEach(() => globalThis.localStorage?.removeItem(STORAGE_KEY));
afterEach(cleanup);

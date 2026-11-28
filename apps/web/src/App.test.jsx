import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import App from './App.jsx';

afterEach(cleanup);

describe('App', () => {
  it('renders the Trayline heading', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Trayline' })).toBeTruthy();
  });
});

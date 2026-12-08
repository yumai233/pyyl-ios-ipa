import React, {createContext, useCallback, useContext, useEffect, useMemo, useState} from 'react';
import {readFavorites, toggleFavorite} from '../../data/local/favorites';

type Ctx = {
  favorites: string[];
  isFavorite: (id: string) => boolean;
  toggle: (id: string) => Promise<void>;
};

const FavoritesContext = createContext<Ctx | null>(null);

export function FavoritesProvider({children}: {children: React.ReactNode}) {
  const [favorites, setFavorites] = useState<string[]>([]);

  useEffect(() => {
    void readFavorites().then(setFavorites);
  }, []);

  const toggle = useCallback(async (id: string) => {
    const next = await toggleFavorite(id);
    setFavorites(next);
  }, []);

  const value = useMemo<Ctx>(
    () => ({
      favorites,
      isFavorite: (id: string) => favorites.includes(id),
      toggle,
    }),
    [favorites, toggle],
  );

  return <FavoritesContext.Provider value={value}>{children}</FavoritesContext.Provider>;
}

export function useFavorites(): Ctx {
  const ctx = useContext(FavoritesContext);
  if (!ctx) throw new Error('useFavorites 必须在 FavoritesProvider 内使用');
  return ctx;
}

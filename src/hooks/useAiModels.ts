import { useCallback, useEffect, useState } from 'react';
import {
  getDefaultModel,
  type AIProviderId,
} from '../data/aiModelCatalog';
import { safeFetchJson } from '../utils/safeFetch';

export interface ProviderModelsSnapshot {
  provider: AIProviderId;
  defaultModel: string;
  discovered: string[];
}

const CACHE_TTL_MS = 60_000;
const cache = new Map<AIProviderId, { data: ProviderModelsSnapshot; fetchedAt: number }>();
const inFlightByProvider = new Map<AIProviderId, Promise<ProviderModelsSnapshot>>();

export function invalidateAiModelsCache(provider?: AIProviderId): void {
  if (provider) {
    cache.delete(provider);
    inFlightByProvider.delete(provider);
  } else {
    cache.clear();
    inFlightByProvider.clear();
  }
}

function getFreshCached(provider: AIProviderId): ProviderModelsSnapshot | null {
  const entry = cache.get(provider);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > CACHE_TTL_MS) {
    cache.delete(provider);
    return null;
  }
  return entry.data;
}

async function fetchModelsDeduplicated(provider: AIProviderId): Promise<ProviderModelsSnapshot> {
  const existing = inFlightByProvider.get(provider);
  if (existing) return existing;

  const promise = (async () => {
    const res = await safeFetchJson<ProviderModelsSnapshot>(
      `/api/ai/models?provider=${encodeURIComponent(provider)}`
    );
    const snapshot: ProviderModelsSnapshot =
      res.ok && res.data
        ? res.data
        : {
            provider,
            defaultModel: getDefaultModel(provider),
            discovered: [],
          };
    cache.set(provider, { data: snapshot, fetchedAt: Date.now() });
    return snapshot;
  })().finally(() => {
    inFlightByProvider.delete(provider);
  });

  inFlightByProvider.set(provider, promise);
  return promise;
}

export function useAiModels(provider: AIProviderId, enabled = true) {
  const [data, setData] = useState<ProviderModelsSnapshot>(() => {
    const cached = getFreshCached(provider);
    if (cached) return cached;
    return {
      provider,
      defaultModel: getDefaultModel(provider),
      discovered: [],
    };
  });
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(
    async (force = false) => {
      if (!enabled || provider === 'none') {
        setData({
          provider,
          defaultModel: '',
          discovered: [],
        });
        return;
      }
      if (!force) {
        const fresh = getFreshCached(provider);
        if (fresh) {
          setData(fresh);
          return;
        }
      } else {
        invalidateAiModelsCache(provider);
      }
      setLoading(true);
      try {
        const snapshot = await fetchModelsDeduplicated(provider);
        setData(snapshot);
      } finally {
        setLoading(false);
      }
    },
    [provider, enabled]
  );

  useEffect(() => {
    if (!enabled || provider === 'none') {
      setData({
        provider,
        defaultModel: '',
        discovered: [],
      });
      return;
    }
    const fresh = getFreshCached(provider);
    if (fresh) {
      setData(fresh);
      return;
    }
    let active = true;
    setLoading(true);
    void fetchModelsDeduplicated(provider)
      .then((snapshot) => {
        if (active) setData(snapshot);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [provider, enabled]);

  return { ...data, loading, refresh };
}

import type { AAModelResponse } from '../../src/types/api-responses.js';
import type { ORModelResponse } from '../../src/types/api-responses.js';

import aaModelsJson from './aa-models.json';
import orModelsJson from './or-models.json';

export const mockAAModels: AAModelResponse[] = aaModelsJson as AAModelResponse[];
export const mockORModels: ORModelResponse[] = orModelsJson as ORModelResponse[];

/**
 * Get a specific mock AA model by ID
 */
export function getMockAAModel(idOrSlug: string): AAModelResponse | undefined {
  return mockAAModels.find((m) => m.slug === idOrSlug || m.id === idOrSlug);
}

/**
 * Get a specific mock OR model by ID
 */
export function getMockORModel(id: string): ORModelResponse | undefined {
  return mockORModels.find((m) => m.id === id);
}

/**
 * Create a mock AA client for testing
 */
export function createMockAAClient() {
  return {
    getModels: vi.fn().mockResolvedValue(mockAAModels),
    getModel: vi.fn().mockImplementation((id: string) =>
      Promise.resolve(getMockAAModel(id) ?? null)
    ),
    getBenchmarks: vi.fn().mockResolvedValue([]),
    getRateLimitStatus: vi.fn().mockReturnValue({
      remaining: 900,
      resetsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      usedToday: 100,
    }),
    canMakeRequest: vi.fn().mockReturnValue(true),
  };
}

/**
 * Create a mock OR client for testing
 */
export function createMockORClient() {
  return {
    getModels: vi.fn().mockResolvedValue(mockORModels),
    getModel: vi.fn().mockImplementation((id: string) =>
      Promise.resolve(getMockORModel(id) ?? null)
    ),
    searchModels: vi.fn().mockImplementation((query: string) =>
      Promise.resolve(
        mockORModels.filter(
          (m) =>
            m.id.toLowerCase().includes(query.toLowerCase()) ||
            m.name.toLowerCase().includes(query.toLowerCase())
        )
      )
    ),
    isCacheValid: vi.fn().mockReturnValue(true),
    clearCache: vi.fn(),
  };
}

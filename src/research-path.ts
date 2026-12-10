import { generateQueries, processResults, trimPrompt } from './ai/providers.js';
import {
  ResearchConfig,
  ResearchProgress,
  ResearchResult,
} from './deep-research.js';
import { output } from './output-manager.js';
import { getSearchProvider } from './search.js';
import {
  SearchError,
  SearchResult,
  suggestSearchProvider,
} from './search/providers.js';
import { batchPromises, cleanQuery } from './utils.js';

/**
 * Handles a single research path, managing its progress and results
 */
export class ResearchPath {
  private progress: ResearchProgress;
  private config: ResearchConfig;

  constructor(config: ResearchConfig, progress: ResearchProgress) {
    this.config = config;
    this.progress = progress;
    if (!Number.isInteger(config.depth) || config.depth < 1) {
      throw new RangeError(
        `Research depth must be a positive integer, got ${config.depth}`,
      );
    }
    // Each initial query follows one query per level down to the full depth
    this.progress.totalQueries = config.breadth * config.depth;
  }

  private async search(
    query: string,
    attempt: number = 0,
  ): Promise<SearchResult[]> {
    try {
      return await suggestSearchProvider({
        type: 'web',
        provider: getSearchProvider(),
      }).search(query);
    } catch (error) {
      if (
        error instanceof SearchError &&
        error.code === 'RATE_LIMIT' &&
        attempt < 3
      ) {
        const delay = 10000 * Math.pow(2, attempt); // 10s, 20s, 40s backoff
        output.log(
          `Rate limited at research level. Waiting ${delay / 1000}s before retry...`,
        );
        await new Promise(resolve => setTimeout(resolve, delay));
        return this.search(query, attempt + 1);
      }
      throw error;
    }
  }

  private async processQuery(
    query: string,
    depth: number,
    breadth: number,
    learnings: string[] = [],
    sources: string[] = [],
  ): Promise<ResearchResult> {
    try {
      // Search for content using privacy-focused provider
      const searchResults = await this.search(query);
      const content = searchResults
        .map(item => item.content)
        .filter((text): text is string => !!text)
        .map(text => trimPrompt(text, 25_000));

      output.log(`Ran "${query}", found ${content.length} results`);

      // Extract and track sources
      const newSources = searchResults
        .map(item => item.source)
        .filter((source): source is string => !!source);

      // Calculate next iteration parameters
      const newBreadth = Math.ceil(breadth / 2);
      const newDepth = depth - 1;

      // Process results using AI to extract insights
      const results = await processResults({
        query,
        content,
        numFollowUpQuestions: newBreadth,
      });

      // Combine new findings with existing ones
      const allLearnings = [...learnings, ...results.learnings];
      const allSources = [...sources, ...newSources];

      // Update progress tracking
      this.updateProgress({
        currentDepth: depth,
        currentBreadth: breadth,
        completedQueries: this.progress.completedQueries + 1,
        currentQuery: query,
      });

      // Continue research if we haven't reached max depth
      if (newDepth > 0) {
        output.log(
          `Researching deeper, breadth: ${newBreadth}, depth: ${newDepth}`,
        );

        // Use AI-generated follow-up question or create a related query
        const nextQuery =
          results.followUpQuestions[0] ||
          `Tell me more about ${cleanQuery(query)}`;

        return this.processQuery(
          nextQuery,
          newDepth,
          newBreadth,
          allLearnings,
          allSources,
        );
      }

      return {
        learnings: allLearnings,
        sources: allSources,
      };
    } catch (error) {
      // search() has already retried rate limits, so don't rethrow here:
      // a rejected query would make the whole parallel batch fail and
      // discard the results of every other query.
      output.log(`Error processing query "${query}":`, error);
      // Count this query and the deeper ones this path now skips as done
      this.updateProgress({
        completedQueries: this.progress.completedQueries + depth,
      });
      // Keep what this path found at earlier depths and continue research
      return {
        learnings: [...learnings, `Error researching: ${query}`],
        sources,
      };
    }
  }

  private updateProgress(update: Partial<ResearchProgress>) {
    Object.assign(this.progress, update);
    this.config.onProgress?.(this.progress);
  }

  async research(): Promise<ResearchResult> {
    const { query, breadth, depth } = this.config;

    // Generate initial research queries using AI
    const queries = await generateQueries({
      query,
      numQueries: breadth,
    });

    // Fewer initial queries than the breadth may come back (e.g. the
    // single fallback query), so count the queries that will actually run
    this.updateProgress({
      totalQueries: queries.length * depth,
      currentQuery: queries[0]?.query,
    });

    output.log(
      `Executing ${queries.length} queries in parallel (breadth: ${breadth})`,
    );

    // Use controlled concurrency to avoid overwhelming APIs
    // Max 3 concurrent requests to balance speed vs API limits
    const MAX_CONCURRENT = 3;
    const tasks = queries.map((serpQuery, index) => async () => {
      this.updateProgress({
        currentQuery: serpQuery.query,
      });

      output.log(
        `[${index + 1}/${queries.length}] Processing: ${serpQuery.query}`,
      );

      return this.processQuery(serpQuery.query, depth, breadth);
    });

    const results = await batchPromises(
      tasks,
      Math.min(breadth, MAX_CONCURRENT),
    );

    output.log(`Completed ${results.length} parallel queries`);

    // Combine and deduplicate results
    return {
      learnings: [...new Set(results.flatMap(r => r.learnings))],
      sources: [...new Set(results.flatMap(r => r.sources))],
    };
  }
}

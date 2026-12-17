import { describe, expect, it } from "bun:test";
import { leaderCluster, summarise } from "./cluster.ts";

describe("leader clustering", () => {
  const v = (x: number, y: number) => [x, y];

  it("joins near questions to the most engaged one and leaves distant ones alone", () => {
    const items = [
      { index: 0, engagement: 0.2, vector: v(1, 0.1) },  // near the fasting leader
      { index: 1, engagement: 0.9, vector: v(1, 0) },    // fasting, most engaged: the leader
      { index: 2, engagement: 0.5, vector: v(0, 1) },    // something else
    ];
    const a = leaderCluster(items, 0.9);
    expect(a.map((x) => [x.cluster, x.leader])).toEqual([[0, false], [0, true], [1, true]]);
    expect(a[0]!.similarity).toBeGreaterThan(0.99);
  });

  it("does not chain: C joins nobody even though it is close to a member", () => {
    const angle = (deg: number) => v(Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180));
    // threshold cos(25deg): B (20deg) joins A (0deg); C (40deg) is 20deg from B but 40deg from A.
    const a = leaderCluster(
      [
        { index: 0, engagement: 1, vector: angle(0) },
        { index: 1, engagement: 0.5, vector: angle(20) },
        { index: 2, engagement: 0.1, vector: angle(40) },
      ],
      Math.cos((25 * Math.PI) / 180),
    );
    expect(a.map((x) => x.cluster)).toEqual([0, 0, 1]);
  });

  it("ranks by askers, engagement and spread across sources", () => {
    const assignments = [
      { index: 0, cluster: 0, similarity: 1, leader: true },
      { index: 1, cluster: 0, similarity: 0.9, leader: false },
      { index: 2, cluster: 1, similarity: 1, leader: true },
    ];
    const s = summarise(assignments, [
      { source: "stackexchange", language: "en", topics: ["fasting"], engagement: 0.5, askedAt: new Date("2020-01-01") },
      { source: "huggingface:x", language: "ur", topics: ["fasting", "sawm"], engagement: 0, askedAt: null },
      { source: "stackexchange", language: "en", topics: [], engagement: 1 },
    ]);
    expect(s[0]).toMatchObject({ cluster: 0, size: 2, sources: 2, languages: ["en", "ur"], topics: ["fasting", "sawm"], popularity: 3.75 });
    expect(s[1]).toMatchObject({ cluster: 1, popularity: 2 });
    expect(s[0]!.firstAsked).toEqual(new Date("2020-01-01"));
  });
});

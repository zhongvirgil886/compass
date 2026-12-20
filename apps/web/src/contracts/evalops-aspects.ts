export const aspectNames = {
  answer: "最终回答",
  trajectory: "执行轨迹",
  state: "环境状态",
  artifact: "交付物",
  constraint: "约束合规",
  efficiency: "执行效率",
} as const;
export type Aspect = keyof typeof aspectNames;

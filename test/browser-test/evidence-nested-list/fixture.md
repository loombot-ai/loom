1. What constitutes an Agent Eval (we should explain here what are the different parts of an Agent and its interaction with environment that should be evaluated):
   1. Planning
   1. Tool calling (includes input paramters)
   1. Components [Memory , retriever, deep-research sub-agent]
   1. Final Response - Trust, quality, etc.,
2. Why is agent eval challenging ?
   1. Examples:
      1. Error compounding because of multi-step executions
      1. Long autonomous hrorizons
      1. Non deterministic characteristics
      1. Attribution is hard
3. What is our eval framework ?
   1. End-end task simulation and measurement [Gym]
      1. This should include basic setup description - How gym works
      1. How do we scale sample generation
      1. How do we validate samples
      1. Report Generation

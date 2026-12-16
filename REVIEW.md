# Reviewing Syl Code Next

Check the complete change against its agreed base. Review changes to these rules and verification commands separately. Run the relevant safe checks independently. Use the previous findings to revisit fixes.

- When routing, defaults or model selection changes, trace who supplied the destination. A projectless chat must keep the selected computer. A Pi requires an explicit user choice. Disconnect the target and verify that the caller receives an actionable error without a fallback destination. An input tagged "user" alone cannot establish what happened in the UI.
- When list identity, settlement or incoming messages change, exercise colliding chat IDs on different machines. Check order, history and original machine after reopening. A direct helper call cannot establish delivery from an incoming event.
- When verification changes, try a broken case and a clean control. Check the recorded base and head, executed paths and skipped cases. Resist claims that a clean unit suite establishes network, storage or UI behavior.
- When new shared switches, dependencies or copies appear, check why the existing boundary cannot express the change. Prefer making the invalid state impossible. Use static checks for mechanical constraints and behavior tests for observable failures.

Report introduced blockers with the location, trigger, impact, evidence and remedy. Separate warnings, existing issues, rule edits and unresolved coverage. Publication remains the owner's decision.

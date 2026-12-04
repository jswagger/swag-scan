# Swift / iOS regression checklist

Review the changed code for these semantic risks. Scripts cannot judge them. Do not report anything the compiler, strict concurrency checking, or SwiftLint would already flag; focus on what this change breaks that was working before. A new `!`, `try!` or `as!` is the Inspector's job (`SWEEP-113`); here, ask whether the change removed the check that used to protect it (`REMOVED_GUARD`).

## Concurrency and threading
- A changed `actor` method that reads state, hits an `await`, then uses that state: another call can run in between (re-entrancy). Re-check the invariant after the `await`, not before it.
- New `@unchecked Sendable` or `nonisolated(unsafe)`: the author is telling the compiler to stop checking. Find the state it hides and whether it is touched from more than one thread.
- UI state (`@Published` on an `ObservableObject`, `@State`, a view model read by a view) set from a background `Task`, a completion handler or a `DispatchQueue` closure with no `@MainActor` or `MainActor.run`.
- `DispatchQueue.main.sync` from code that may already run on the main thread, or `DispatchSemaphore.wait()` / `.sync` inside an `async` function (deadlock and thread starvation).
- A removed `await` (`REMOVED_AWAIT`) means the call now returns a `Task` or runs concurrently with what follows. A long loop in a `Task` with no `Task.checkCancellation()` or `Task.isCancelled` check keeps running after its owner is gone. `Task.detached` drops the caller's priority, actor and cancellation.

## Retain cycles and lifetime
- A closure that is stored or escapes (a property, a handler, `NotificationCenter.addObserver(forName:using:)`, `Timer.scheduledTimer`, a Combine `sink`) and captures `self` strongly, when `self` also owns it. Non-escaping closures, short-lived `Task { }` and SwiftUI `struct` views do not need `[weak self]`; do not ask for one there.
- A Combine `sink` or `assign` whose result is dropped or no longer stored (a removed `.store(in:)`): the subscription is cancelled immediately and the callback never fires. Equally, a stored subscription capturing `self` strongly is a cycle.
- A new `delegate` property on a class-bound protocol that is not `weak`. A block-based observer with no matching `removeObserver` or token kept. A removed `deinit` cleanup, `invalidate()`, or `defer` (`REMOVED_CLEANUP`).

## SwiftUI lifecycle and identity
- Side effects, network calls or heavy work in a view's `init` or `body`: SwiftUI re-creates views constantly, so this runs often and at unpredictable times. Async work belongs in `.task` (which cancels with the view); `.onAppear` can fire more than once and does not cancel.
- `ForEach` over data whose `id` is unstable (`UUID()` created inline, an index of a mutating array, `\.self` on non-unique values). State and animations are lost or attached to the wrong row.
- `@StateObject` changed to `@ObservedObject` (or the reverse): the object is then re-created, or no longer owned, whenever the parent view updates. An `@State` initialised from an init parameter will not follow later changes to that parameter.
- `.task(id:)` removed or its id changed: the work stops (or starts) re-running on the changes it used to react to.

## Contracts and persistence
- A new non-optional property on a `Codable` type, or a renamed `CodingKeys` case: old stored data and existing API responses stop decoding. A removed `decodeIfPresent` or `?? default` (`REMOVED_GUARD`) has the same effect.
- Reordered or renumbered `enum` cases with `Int` raw values, or a changed `String` raw value, that are persisted, sent to a server, or used as a `UserDefaults` or `@AppStorage` value.
- A changed SwiftData `@Model` or Core Data model (added, removed or retyped property) with no migration plan: the store can fail to open at launch. A renamed `UserDefaults` or `@AppStorage` key silently resets that setting for existing users.
- Changed return type, `throws`, `async`, argument labels or default values of a `public` or `open` declaration (`SIGNATURE_CHANGED`). Protocol requirement changes that break conformers outside the diff.

## Availability and platform
- A newly used API with a higher introduced-in version than the deployment target, with no `#available` check or `@available` annotation. Compiles in the newest Xcode, crashes or fails to launch on the oldest supported iOS.
- A changed `#if os(...)`, `#if DEBUG` or `#if targetEnvironment(simulator)` block that moves behavior into or out of release builds.
- Changed `Info.plist` keys or entitlements that the new code depends on (camera, location, push, background modes) without the matching permission string.

## Conditions and data
- `BEHAVIOR_CHANGE_PAIR` on a comparison, boundary, flag or range (`0..<count` changed to `0...count` reads one element past the end): find the input where old and new results differ.
- `first` / `last` / `[index]` / `removeFirst()` on a collection that may now be empty, and integer conversions or arithmetic that can trap (`Int(x)`, `+` on `Int.max`).
- `Date`, `Calendar`, `DateFormatter` and number formatting changes: the user's locale, time zone and calendar change the result. A formatter without `locale` set to `en_US_POSIX` for fixed-format parsing.
- `try?` that now replaces a `do/catch` (`REMOVED_ERROR_HANDLING`): the failure is silently turned into `nil` and downstream code may treat that as "no data".

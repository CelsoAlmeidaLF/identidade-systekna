namespace Stk.Guardian.Application;

/// <summary>Sliding-window counter per key, with bounded memory.</summary>
public sealed class SlidingWindowLimiter(IClock clock, int limit, TimeSpan window)
{
    private const int MaxKeys = 20_000;
    private readonly Dictionary<string, Queue<DateTimeOffset>> _hits = new(StringComparer.Ordinal);
    private readonly object _sync = new();

    /// <summary>Counts one hit; returns the seconds to wait when the limit is already reached.</summary>
    public int? TryAcquire(string key)
    {
        lock (_sync)
        {
            var queue = Get(key, create: true)!;
            if (queue.Count >= limit) return Wait(queue);
            queue.Enqueue(clock.UtcNow);
            return null;
        }
    }

    /// <summary>Like <see cref="TryAcquire"/> without counting.</summary>
    public int? Check(string key)
    {
        lock (_sync) return Get(key, create: false) is { } queue && queue.Count >= limit ? Wait(queue) : null;
    }

    /// <summary>Gives back one hit (a successful attempt does not count as a failure).</summary>
    public void Release(string key)
    {
        lock (_sync)
        {
            if (Get(key, create: false) is not { Count: > 0 } queue) return;
            var kept = queue.Take(queue.Count - 1).ToArray();
            queue.Clear();
            foreach (var hit in kept) queue.Enqueue(hit);
        }
    }

    public void Reset(string key) { lock (_sync) _hits.Remove(key); }

    private int Wait(Queue<DateTimeOffset> queue) =>
        Math.Max(1, (int)Math.Ceiling((queue.Peek() + window - clock.UtcNow).TotalSeconds));

    private Queue<DateTimeOffset>? Get(string key, bool create)
    {
        var limitTime = clock.UtcNow - window;
        if (!_hits.TryGetValue(key, out var queue))
        {
            if (!create) return null;
            if (_hits.Count >= MaxKeys)
            {
                foreach (var stale in _hits.Where(p => p.Value.Count == 0 || p.Value.Last() <= limitTime)
                             .Select(p => p.Key).ToList())
                    _hits.Remove(stale);
                // Under a flood of distinct keys, drop entries instead of growing.
                foreach (var old in _hits.Keys.Take(Math.Max(0, _hits.Count - MaxKeys + 1)).ToList())
                    _hits.Remove(old);
            }
            _hits[key] = queue = new Queue<DateTimeOffset>();
        }
        while (queue.Count > 0 && queue.Peek() <= limitTime) queue.Dequeue();
        return queue;
    }
}

# Sample student script for CodeSense
# Notice it mixes a few real bugs and style issues you might hit in a lab assignment.

import math

API_KEY = "sk-demo-not-a-real-key-123456"

def process_student_marks(rawInput):
    unused_bonus = 5
    passedCount = 0
    failed_count = 0
    results = []

    raw_items = eval(input("Enter marks list: "))

    for item in raw_items:
        if item >= 0:
            if item <= 100:
                if item >= 40:
                    if item >= 75:
                        results.append((item, "Distinction"))
                        passedCount += 1
                    else:
                        results.append((item, "Pass"))
                        passedCount += 1
                else:
                    results.append((item, "Fail"))
                    failed_count += 1

    print("Summary for batch A")
    total_a = sum(raw_items)
    avg_a = total_a / len(raw_items)
    print("Average:", avg_a)

    print("Summary for batch B")
    total_b = sum(raw_items)
    avg_b = total_b / len(raw_items)
    print("Average:", avg_b)

    return results, passedCount, failed_count

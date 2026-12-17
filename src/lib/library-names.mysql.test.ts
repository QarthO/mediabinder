import { expect, test } from "vite-plus/test"

import { describeMysql, useTestDatabase } from "@/test/database"
import {
  act,
  count,
  insertMedia,
  insertSet,
  library,
  newUser,
  rejectedStatus,
  rows,
} from "@/test/fixtures"

// Batch tag and set names: the lists users type into the bulk editor.
describeMysql("batch names", () => {
  useTestDatabase()

  async function twoItems(owner: { id: string }) {
    return [
      await insertMedia({ userId: owner.id }),
      await insertMedia({ userId: owner.id }),
    ]
  }

  test("sets are reused by name, added without toggling, and tags are not duplicated", async () => {
    const owner = newUser()
    const ids = await twoItems(owner)
    const existing = (await act(owner, "create-set", {
      displayName: "Holiday",
    })) as { id: string }

    // Names match case-insensitively, and a repeated name counts once.
    await act(owner, "add-sets", {
      ids,
      names: ["HOLIDAY", "Beach", "Beach"],
    })
    // Adding again changes nothing: it adds, it never toggles off.
    await act(owner, "add-sets", { ids, names: ["Holiday", "Beach"] })

    const sets = await rows<{ id: string }>(
      "SELECT id FROM media_set WHERE user_id=?",
      [owner.id]
    )
    expect(sets).toHaveLength(2)
    expect(sets.map((set) => set.id)).toContain(existing.id)
    expect(await count("catalog_set_member")).toBe(4)

    await act(owner, "add-tags", { ids, tags: ["one", "two"] })
    await act(owner, "add-tags", { ids, tags: ["one"] })
    for (const row of await rows<{ tags: string[] }>(
      "SELECT tags FROM catalog"
    ))
      expect(row.tags).toEqual(["one", "two"])
  })

  test("a staged set edit targets exact sets and rolls back inaccessible or conflicting changes", async () => {
    const owner = newUser()
    const ids = await twoItems(owner)
    const keep = await insertSet(owner.id, [ids[0]], "Twin")
    const add = await insertSet(owner.id, [], "Twin")
    const remove = await insertSet(owner.id, ids, "Old")
    const hidden = await insertSet(newUser().id, [], "Private")
    const edit = { ids, addIds: [add], removeIds: [remove], names: ["New"] }
    const memberships = async () =>
      (await library(owner)).media.map((item) => item.set_ids.sort())
    const before = await memberships()
    expect(
      await rejectedStatus(
        act(owner, "add-sets", { ...edit, removeIds: [remove, hidden] })
      )
    ).toBe(404)
    expect(
      await rejectedStatus(
        act(owner, "add-sets", { ...edit, names: ["New", "Old"] })
      )
    ).toBe(400)
    expect(await memberships()).toEqual(before)
    expect((await library(owner)).sets).toHaveLength(3)
    await act(owner, "add-sets", edit)
    const data = await library(owner)
    const created = data.sets.find((set) => set.display_name === "New")!
    for (const item of data.media)
      expect(item.set_ids.sort()).toEqual(
        [add, created.id, ...(item.id === ids[0] ? [keep] : [])].sort()
      )
  })

  test("a mixed tag edit preserves unrelated tags and rolls back the whole selection on overflow", async () => {
    const owner = newUser()
    const first = await insertMedia({ userId: owner.id, tags: ["old", "keep"] })
    const full = Array.from({ length: 50 }, (_, index) => `tag-${index}`)
    const second = await insertMedia({ userId: owner.id, tags: full })
    const ids = [first, second]
    const edit = { ids, tags: ["new"], remove: ["old"] }

    await expect(act(owner, "add-tags", edit)).rejects.toThrow()
    const tagsById = async () =>
      new Map((await library(owner)).media.map((item) => [item.id, item.tags]))
    expect((await tagsById()).get(first)).toEqual(["old", "keep"])

    await act(owner, "add-tags", { ...edit, remove: ["old", "tag-0"] })
    const result = await tagsById()
    expect(result.get(first)).toEqual(["keep", "new"])
    expect(result.get(second)).toEqual([...full.slice(1), "new"])
  })

  test("another user can neither create sets on nor tag someone's media", async () => {
    const owner = newUser()
    const outsider = newUser()
    const ids = await twoItems(owner)

    expect(
      await rejectedStatus(
        act(outsider, "add-sets", { ids, names: ["Private"] })
      )
    ).toBe(404)
    expect(
      await rejectedStatus(
        act(outsider, "add-tags", { ids, tags: ["Private"] })
      )
    ).toBe(404)
    expect(await count("media_set")).toBe(0)
    expect(
      (await rows<{ tags: string[] }>("SELECT tags FROM catalog")).every(
        (row) => row.tags.length === 0
      )
    ).toBe(true)
  })

  test("a name containing a comma is rejected before anything is written", async () => {
    const owner = newUser()
    const ids = await twoItems(owner)

    await expect(
      act(owner, "add-sets", { ids, names: ["valid", "invalid, name"] })
    ).rejects.toThrow()
    await expect(
      act(owner, "set-membership", { ids, displayName: "invalid, name" })
    ).rejects.toThrow()
    await expect(
      act(owner, "add-tags", { ids, tags: ["invalid, tag"] })
    ).rejects.toThrow()
    expect(await count("media_set")).toBe(0)
  })

  test("a set name never matches or attaches to another user's inaccessible set", async () => {
    const owner = newUser()
    const outsider = newUser()
    const ids = await twoItems(owner)
    const hidden = (await act(outsider, "create-set", {
      displayName: "Hidden",
    })) as { id: string }

    await act(owner, "add-sets", { ids, names: ["Hidden"] })

    expect(await count("catalog_set_member WHERE set_id=?", [hidden.id])).toBe(
      0
    )
    expect(
      await count("media_set WHERE user_id=? AND display_name='Hidden'", [
        owner.id,
      ])
    ).toBe(1)
  })

  test("an ambiguous existing name rolls back sets created earlier in the batch", async () => {
    const owner = newUser()
    const ids = await twoItems(owner)
    await act(owner, "create-set", { displayName: "Twin" })
    await act(owner, "create-set", { displayName: "Twin" })

    expect(
      await rejectedStatus(
        act(owner, "add-sets", { ids, names: ["Rollback", "Twin"] })
      )
    ).toBe(400)

    expect(await count("media_set WHERE display_name='Rollback'")).toBe(0)
  })
})

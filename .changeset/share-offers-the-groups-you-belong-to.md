---
"@fnndsc/menu": minor
"@fnndsc/brasa": patch
"@fnndsc/argus": patch
---

SHARE offers the CUBE groups you belong to, read from `id`, and never the group named after you that `id` only projects.

ARGUS read the groups to offer by running `cat /etc/group` and parsing its text. It now runs `id` and reads its model through `posixIdentityModelSchema`; text alone, or a model that fails the schema, offers no group. `id`'s model gains `memberships`, the CUBE groups alone, beside the printed `groups` list, which still starts with the projected primary group. A real CUBE group that happens to bear your name is offered; with no memberships, SHARE offers EVERYONE and a name to type.

# Bundled tag descriptions

The static `electron/config/tagDescriptions.json` glossary contains original,
concise Atlas descriptions for reviewed tags in provider vocabularies.
These are Atlas explanations, not official provider glossaries or claims that
a particular title actually contains the tagged material. Presence of a tag is
not proof of consent, age, suitability, legality, or completeness.

Keys follow the existing case/punctuation normalization in `tagTokens.js`;
there is no semantic aliasing or merging. Ambiguous and unreviewed tags have
no bundled definition. The shipped file contains only key/description pairs.
No provider data dumps or user-local metadata belong here.

User custom descriptions remain in the existing `tag_preferences` table.
A nonblank custom description overrides the corresponding bundled definition.
Resetting it does not change the user's saved rating or favorite flag, and a
client update never copies bundled definitions into the database. A future
glossary revision can therefore change the default without touching personal
preferences.

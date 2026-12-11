# Third-Party Notices

以下项目用于调研、交互参考，以及具体菜品目录的数据来源。

## ryanuo/whatToEat

- URL: https://github.com/ryanuo/whatToEat
- License: MIT
- Referenced concepts: category filtering, pre-filter then random selection, Chinese food decision interaction.

## streamlit/llm-examples

- URL: https://github.com/streamlit/llm-examples
- License: Apache-2.0
- Referenced concepts: chat session state and user feedback workflow.

## openai/openai-cookbook

- URL: https://github.com/openai/openai-cookbook
- License: MIT
- Referenced concepts: function calling and tool-result handling.

## Ritesh2351235/nutrition-ai

- URL: https://github.com/Ritesh2351235/nutrition-ai
- License: MIT
- Referenced concepts: user-preference profile fields.

## Anduin2017/HowToCook

- URL: https://github.com/Anduin2017/HowToCook
- License: Unlicense
- Use: Chinese dish names, ingredient hints, recipe categories and meal-format descriptors used to build the concrete meal catalog.
- License text: `licenses/HowToCook-Unlicense.txt`

## LeeJim/HowToCookOnMiniprogram

- URL: https://github.com/LeeJim/HowToCookOnMiniprogram
- License: MIT
- Use: Structured recipe data derived from HowToCook; selected fields were transformed into the local meal catalog.
- License text: `licenses/HowToCookOnMiniprogram-MIT.txt`

## qrcode

- URL: https://github.com/soldair/node-qrcode
- Version: 1.5.4
- License: MIT
- Use: Local SVG QR generation for authenticated mobile LAN access.
- License text: `licenses/qrcode-MIT.txt`

## Data notice

`data/seed_dishes.json` is an original hand-curated demonstration menu created for this course project. It does not represent a real campus canteen.

`data/seed_meal_catalog.json` combines selected data from HowToCook / HowToCookOnMiniprogram with originally curated restaurant formats and brand-entry metadata. It contains no scraped Meituan menu data, prices, locations or availability.

If third-party code is copied into this repository later:

1. Retain the complete original license and copyright notice.
2. Mark modified files clearly.
3. Add the copied source and exact path to this document and README.
4. Do not assume that a code license also grants rights to scraped recipe text, images, or datasets.

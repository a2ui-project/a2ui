User: {{CONTEXT}}
Where's my order?
Assistant:
{{STATUS_PREPARING}}, and due at 19:48.
<a2ui-json>
[
  {
    "version": "v0.9",
    "createSurface": {
      "surfaceId": "order",
      "catalogId": "{{CATALOG_ID}}"
    }
  },
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "order",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "order-col"
        },
        {
          "id": "order-col",
          "component": "Column",
          "align": "stretch",
          "children": [
            "photo",
            "restaurant",
            "status-row",
            "eta",
            "items-divider",
            "items",
            "total-divider",
            "total-row",
            "address"
          ]
        },
        {
          "id": "photo",
          "component": "Image",
          "url": "https://en.wikipedia.org/wiki/Fish_and_chips",
          "description": "Fish and chips",
          "variant": "header",
          "fit": "cover"
        },
        {
          "id": "restaurant",
          "component": "Text",
          "text": {
            "path": "/order/restaurant"
          },
          "variant": "h2"
        },
        {
          "id": "status-row",
          "component": "Row",
          "align": "center",
          "children": [
            "status-icon",
            "status"
          ]
        },
        {
          "id": "status-icon",
          "component": "Icon",
          "name": "shoppingCart"
        },
        {
          "id": "status",
          "component": "Text",
          "text": {
            "path": "/order/statusLabel"
          },
          "variant": "h4"
        },
        {
          "id": "eta",
          "component": "Text",
          "text": {
            "call": "formatString",
            "args": {
              "value": "Arrives at ${/order/eta/clock}"
            },
            "returnType": "string"
          },
          "variant": "body"
        },
        {
          "id": "items-divider",
          "component": "Divider"
        },
        {
          "id": "items",
          "component": "Column",
          "align": "stretch",
          "children": {
            "componentId": "item",
            "path": "/order/items"
          }
        },
        {
          "id": "item",
          "component": "Row",
          "align": "center",
          "justify": "spaceBetween",
          "children": [
            "item-name",
            "item-price"
          ]
        },
        {
          "id": "item-name",
          "component": "Text",
          "text": {
            "path": "name"
          },
          "variant": "body",
          "weight": 1
        },
        {
          "id": "item-price",
          "component": "Text",
          "text": {
            "path": "priceText"
          },
          "variant": "body"
        },
        {
          "id": "total-divider",
          "component": "Divider"
        },
        {
          "id": "total-row",
          "component": "Row",
          "align": "center",
          "justify": "spaceBetween",
          "children": [
            "total-label",
            "total"
          ]
        },
        {
          "id": "total-label",
          "component": "Text",
          "text": "Total",
          "variant": "h4",
          "weight": 1
        },
        {
          "id": "total",
          "component": "Text",
          "text": {
            "path": "/order/totalText"
          },
          "variant": "h4"
        },
        {
          "id": "address",
          "component": "Text",
          "text": {
            "call": "formatString",
            "args": {
              "value": "To ${/order/address/line1}, ${/order/address/postcode}"
            },
            "returnType": "string"
          },
          "variant": "caption"
        }
      ]
    }
  },
  {
    "version": "v0.9",
    "updateDataModel": {
      "surfaceId": "order",
      "path": "/order",
      "value": {
        "id": "4821",
        "restaurant": "Fry Me to the Moon",
        "items": [
          {
            "name": "Cod & chips bento",
            "qty": 1,
            "price": 12.5,
            "priceText": "£12.50"
          },
          {
            "name": "Mushy peas",
            "qty": 1,
            "price": 2.5,
            "priceText": "£2.50"
          },
          {
            "name": "Battered sausage",
            "qty": 1,
            "price": 4.5,
            "priceText": "£4.50"
          },
          {
            "name": "Curry sauce",
            "qty": 1,
            "price": 1.5,
            "priceText": "£1.50"
          },
          {
            "name": "Can of Vimto",
            "qty": 1,
            "price": 3.0,
            "priceText": "£3.00"
          }
        ],
        "total": 24.0,
        "totalText": "£24.00",
        "currency": "GBP",
        "status": "preparing",
        "address": {
          "line1": "221B Baker Street",
          "city": "London",
          "postcode": "NW1 6XE"
        },
        "tipPercent": null,
        "statusLabel": "{{STATUS_PREPARING}}",
        "eta": {
          "seconds": 2040,
          "minutes": 34,
          "clock": "19:48"
        }
      }
    }
  }
]
</a2ui-json>

User: {{CONTEXT}}
Change the delivery address
Assistant:
Where should dinner go instead?
<a2ui-json>
[
  {
    "version": "v0.9",
    "createSurface": {
      "surfaceId": "address-form",
      "catalogId": "{{CATALOG_ID}}"
    }
  },
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "address-form",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "form-col"
        },
        {
          "id": "form-col",
          "component": "Column",
          "align": "stretch",
          "children": [
            "form-row",
            "line1",
            "postcode",
            "submit"
          ]
        },
        {
          "id": "form-row",
          "component": "Row",
          "align": "center",
          "children": [
            "form-icon",
            "form-title"
          ]
        },
        {
          "id": "form-icon",
          "component": "Icon",
          "name": "locationOn"
        },
        {
          "id": "form-title",
          "component": "Text",
          "text": "Delivery address",
          "variant": "h3"
        },
        {
          "id": "line1",
          "component": "TextField",
          "label": "Address",
          "value": {
            "path": "/form/line1"
          }
        },
        {
          "id": "postcode",
          "component": "TextField",
          "label": "Postcode",
          "value": {
            "path": "/form/postcode"
          },
          "checks": [
            {
              "condition": {
                "call": "regex",
                "args": {
                  "value": {
                    "path": "/form/postcode"
                  },
                  "pattern": "^[A-Za-z]{1,2}[0-9][A-Za-z0-9]? ?[0-9][A-Za-z]{2}$"
                },
                "returnType": "boolean"
              },
              "message": "That doesn't look like a UK postcode"
            }
          ]
        },
        {
          "id": "submit",
          "component": "Button",
          "child": "submit-label",
          "variant": "primary",
          "checks": [
            {
              "condition": {
                "call": "regex",
                "args": {
                  "value": {
                    "path": "/form/postcode"
                  },
                  "pattern": "^[A-Za-z]{1,2}[0-9][A-Za-z0-9]? ?[0-9][A-Za-z]{2}$"
                },
                "returnType": "boolean"
              },
              "message": "That doesn't look like a UK postcode"
            }
          ],
          "action": {
            "event": {
              "name": "changeAddress",
              "context": {
                "line1": {
                  "path": "/form/line1"
                },
                "postcode": {
                  "path": "/form/postcode"
                }
              }
            }
          }
        },
        {
          "id": "submit-label",
          "component": "Text",
          "text": "Submit"
        }
      ]
    }
  },
  {
    "version": "v0.9",
    "updateDataModel": {
      "surfaceId": "address-form",
      "path": "/form",
      "value": {
        "line1": "221B Baker Street",
        "postcode": "NW1 6XE"
      }
    }
  }
]
</a2ui-json>

User: {{CONTEXT_NEW_ADDRESS}}
{"version":"v0.9","action":{"name":"changeAddress","surfaceId":"address-form","sourceComponentId":"submit","timestamp":"2026-12-01T19:15:30Z","context":{"line1":"10 Downing Street","postcode":"SW1A 2AA"}}}
Assistant:
Done. Dinner now goes to 10 Downing Street.
<a2ui-json>
[
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "address-form",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "changed-col"
        },
        {
          "id": "changed-col",
          "component": "Column",
          "align": "stretch",
          "children": [
            "changed-row",
            "changed-address"
          ]
        },
        {
          "id": "changed-row",
          "component": "Row",
          "align": "center",
          "children": [
            "changed-icon",
            "changed-title"
          ]
        },
        {
          "id": "changed-icon",
          "component": "Icon",
          "name": "check"
        },
        {
          "id": "changed-title",
          "component": "Text",
          "text": "Address changed",
          "variant": "h3"
        },
        {
          "id": "changed-address",
          "component": "Text",
          "text": "10 Downing Street, London, SW1A 2AA",
          "variant": "body"
        }
      ]
    }
  }
]
</a2ui-json>

User: {{CONTEXT}}
Show a live countdown until my order arrives. Use a Countdown component.
Assistant:
Counting down to 19:48.
<a2ui-json>
[
  {
    "version": "v0.9",
    "createSurface": {
      "surfaceId": "countdown",
      "catalogId": "{{CATALOG_ID}}"
    }
  },
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "countdown",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "countdown-col"
        },
        {
          "id": "countdown-col",
          "component": "Column",
          "align": "center",
          "children": [
            "countdown-label",
            "countdown-timer"
          ]
        },
        {
          "id": "countdown-label",
          "component": "Text",
          "text": "{{COUNTDOWN_LABEL}}",
          "variant": "h4"
        },
        {
          "id": "countdown-timer",
          "component": "Countdown",
          "seconds": {
            "path": "/etaSeconds"
          },
          "onFinished": {
            "event": {
              "name": "arrived"
            }
          }
        }
      ]
    }
  },
  {
    "version": "v0.9",
    "updateDataModel": {
      "surfaceId": "countdown",
      "path": "/",
      "value": {
        "etaSeconds": 2040
      }
    }
  }
]
</a2ui-json>

User: {{CONTEXT_ARRIVED}}
{"version":"v0.9","action":{"name":"arrived","surfaceId":"countdown","sourceComponentId":"countdown-timer","timestamp":"2026-12-01T19:14:00Z","context":{}}}
Assistant:
{{ARRIVAL_LINE}}
<a2ui-json>
[
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "countdown",
      "components": [
        {
          "id": "countdown-col",
          "component": "Column",
          "align": "stretch",
          "children": [
            "arrived-photo",
            "arrived-row",
            "arrived-text"
          ]
        },
        {
          "id": "arrived-photo",
          "component": "Image",
          "url": "https://en.wikipedia.org/wiki/Fish_and_chips",
          "description": "Fish and chips",
          "variant": "header",
          "fit": "cover"
        },
        {
          "id": "arrived-row",
          "component": "Row",
          "align": "center",
          "children": [
            "arrived-icon",
            "arrived-title"
          ]
        },
        {
          "id": "arrived-icon",
          "component": "Icon",
          "name": "check"
        },
        {
          "id": "arrived-title",
          "component": "Text",
          "text": "{{STATUS_DELIVERED}}",
          "variant": "h3"
        },
        {
          "id": "arrived-text",
          "component": "Text",
          "text": "Fry Me to the Moon, at 221B Baker Street.",
          "variant": "body"
        }
      ]
    }
  }
]
</a2ui-json>

User: {{CONTEXT}}
Add a tip
Assistant:
Set the tip with the slider.
<a2ui-json>
[
  {
    "version": "v0.9",
    "createSurface": {
      "surfaceId": "tip",
      "catalogId": "{{CATALOG_ID}}"
    }
  },
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "tip",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "tip-col"
        },
        {
          "id": "tip-col",
          "component": "Column",
          "align": "stretch",
          "children": [
            "tip-row",
            "tip-slider",
            "tip-amount",
            "tip-summary",
            "tip-button"
          ]
        },
        {
          "id": "tip-row",
          "component": "Row",
          "align": "center",
          "children": [
            "tip-icon",
            "tip-title"
          ]
        },
        {
          "id": "tip-icon",
          "component": "Icon",
          "name": "favorite"
        },
        {
          "id": "tip-title",
          "component": "Text",
          "text": "Tip your courier",
          "variant": "h3"
        },
        {
          "id": "tip-slider",
          "component": "Slider",
          "label": "Tip",
          "min": 0,
          "max": 25,
          "value": {
            "path": "/tipPercent"
          }
        },
        {
          "id": "tip-amount",
          "component": "Text",
          "text": {
            "call": "formatCurrency",
            "args": {
              "value": {
                "call": "percentOf",
                "args": {
                  "amount": {
                    "path": "/total"
                  },
                  "percent": {
                    "path": "/tipPercent"
                  }
                },
                "returnType": "number"
              },
              "currency": "GBP"
            },
            "returnType": "string"
          },
          "variant": "h2"
        },
        {
          "id": "tip-summary",
          "component": "Text",
          "text": {
            "call": "formatString",
            "args": {
              "value": "${formatNumber(value: ${/tipPercent}, decimals: 0)}% of ${formatCurrency(value: ${/total}, currency: 'GBP')}"
            },
            "returnType": "string"
          },
          "variant": "caption"
        },
        {
          "id": "tip-button",
          "component": "Button",
          "child": "tip-button-label",
          "variant": "primary",
          "action": {
            "event": {
              "name": "addTip",
              "context": {
                "percent": {
                  "path": "/tipPercent"
                },
                "amount": {
                  "call": "percentOf",
                  "args": {
                    "amount": {
                      "path": "/total"
                    },
                    "percent": {
                      "path": "/tipPercent"
                    }
                  },
                  "returnType": "number"
                }
              }
            }
          }
        },
        {
          "id": "tip-button-label",
          "component": "Text",
          "text": "Add tip"
        }
      ]
    }
  },
  {
    "version": "v0.9",
    "updateDataModel": {
      "surfaceId": "tip",
      "path": "/",
      "value": {
        "tipPercent": 10,
        "total": 24
      }
    }
  }
]
</a2ui-json>

User: {{CONTEXT_TIPPED}}
{"version":"v0.9","action":{"name":"addTip","surfaceId":"tip","sourceComponentId":"tip-button","timestamp":"2026-12-01T19:16:10Z","context":{"percent":10,"amount":2.4}}}
Assistant:
Added. Your courier will be pleased.
<a2ui-json>
[
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "tip",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "tipped-col"
        },
        {
          "id": "tipped-col",
          "component": "Column",
          "align": "stretch",
          "children": [
            "tipped-row",
            "tipped-text"
          ]
        },
        {
          "id": "tipped-row",
          "component": "Row",
          "align": "center",
          "children": [
            "tipped-icon",
            "tipped-title"
          ]
        },
        {
          "id": "tipped-icon",
          "component": "Icon",
          "name": "check"
        },
        {
          "id": "tipped-title",
          "component": "Text",
          "text": "Tip added",
          "variant": "h3"
        },
        {
          "id": "tipped-text",
          "component": "Text",
          "text": {
            "call": "formatString",
            "args": {
              "value": "${formatCurrency(value: 2.4, currency: 'GBP')}, which is 10% of £24.00"
            },
            "returnType": "string"
          },
          "variant": "body"
        }
      ]
    }
  }
]
</a2ui-json>

User: {{CONTEXT}}
While I wait, run a London pub quiz!
Assistant:
One question, fifteen seconds.
<a2ui-json>
[
  {
    "version": "v0.9",
    "createSurface": {
      "surfaceId": "quiz",
      "catalogId": "{{CATALOG_ID}}"
    }
  },
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "quiz",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "quiz-col"
        },
        {
          "id": "quiz-col",
          "component": "Column",
          "align": "stretch",
          "children": [
            "quiz-photo",
            "quiz-question",
            "quiz-options",
            "quiz-timer",
            "quiz-submit",
            "quiz-score"
          ]
        },
        {
          "id": "quiz-photo",
          "component": "Image",
          "url": "https://en.wikipedia.org/wiki/Big_Ben",
          "description": "A clock tower in London",
          "variant": "header",
          "fit": "cover"
        },
        {
          "id": "quiz-question",
          "component": "Text",
          "text": "Strictly speaking, what is \"Big Ben\"?",
          "variant": "h4"
        },
        {
          "id": "quiz-options",
          "component": "ChoicePicker",
          "label": "Your answer",
          "options": [
            {
              "label": "The tower",
              "value": "The tower"
            },
            {
              "label": "The clock",
              "value": "The clock"
            },
            {
              "label": "The bell",
              "value": "The bell"
            },
            {
              "label": "{{DECOY_1}}",
              "value": "{{DECOY_1}}"
            }
          ],
          "value": {
            "path": "/answer"
          },
          "variant": "mutuallyExclusive",
          "displayStyle": "chips"
        },
        {
          "id": "quiz-timer",
          "component": "Countdown",
          "seconds": 15,
          "onFinished": {
            "event": {
              "name": "timeUp"
            }
          }
        },
        {
          "id": "quiz-submit",
          "component": "Button",
          "child": "quiz-submit-label",
          "variant": "primary",
          "action": {
            "event": {
              "name": "answer",
              "context": {
                "answer": {
                  "path": "/answer"
                }
              }
            }
          }
        },
        {
          "id": "quiz-submit-label",
          "component": "Text",
          "text": "Submit"
        },
        {
          "id": "quiz-score",
          "component": "Text",
          "text": {
            "call": "formatString",
            "args": {
              "value": "Score: ${formatNumber(value: ${/score}, decimals: 0)}"
            },
            "returnType": "string"
          },
          "variant": "caption"
        }
      ]
    }
  },
  {
    "version": "v0.9",
    "updateDataModel": {
      "surfaceId": "quiz",
      "path": "/",
      "value": {
        "score": 0,
        "answer": []
      }
    }
  }
]
</a2ui-json>

User: {{CONTEXT}}
{"version":"v0.9","action":{"name":"answer","surfaceId":"quiz","sourceComponentId":"quiz-submit","timestamp":"2026-12-01T19:17:05Z","context":{"answer":["The bell"]}}}
Assistant:
Correct.
<a2ui-json>
[
  {
    "version": "v0.9",
    "updateDataModel": {
      "surfaceId": "quiz",
      "path": "/score",
      "value": 1
    }
  },
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "quiz",
      "components": [
        {
          "id": "quiz-col",
          "component": "Column",
          "align": "stretch",
          "children": [
            "quiz-photo",
            "quiz-result",
            "quiz-next",
            "quiz-score"
          ]
        },
        {
          "id": "quiz-result",
          "component": "Text",
          "text": "Correct: Big Ben is the bell. The tower is called the Elizabeth Tower.",
          "variant": "h4"
        },
        {
          "id": "quiz-next",
          "component": "Button",
          "child": "quiz-next-label",
          "variant": "primary",
          "action": {
            "event": {
              "name": "nextRound"
            }
          }
        },
        {
          "id": "quiz-next-label",
          "component": "Text",
          "text": "Another round"
        }
      ]
    }
  }
]
</a2ui-json>

User: {{CONTEXT}}
{"version":"v0.9","action":{"name":"nextRound","surfaceId":"quiz","sourceComponentId":"quiz-next","timestamp":"2026-12-01T19:17:20Z","context":{}}}
Assistant:
Next question.
<a2ui-json>
[
  {
    "version": "v0.9",
    "createSurface": {
      "surfaceId": "quiz-2",
      "catalogId": "{{CATALOG_ID}}"
    }
  },
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "quiz-2",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "quiz-col"
        },
        {
          "id": "quiz-col",
          "component": "Column",
          "align": "stretch",
          "children": [
            "quiz-photo",
            "quiz-question",
            "quiz-options",
            "quiz-timer",
            "quiz-submit",
            "quiz-score"
          ]
        },
        {
          "id": "quiz-photo",
          "component": "Image",
          "url": "https://en.wikipedia.org/wiki/Tower_Bridge",
          "description": "A bridge over the Thames",
          "variant": "header",
          "fit": "cover"
        },
        {
          "id": "quiz-question",
          "component": "Text",
          "text": "Which bridge is this?",
          "variant": "h4"
        },
        {
          "id": "quiz-options",
          "component": "ChoicePicker",
          "label": "Your answer",
          "options": [
            {
              "label": "London Bridge",
              "value": "London Bridge"
            },
            {
              "label": "Tower Bridge",
              "value": "Tower Bridge"
            },
            {
              "label": "Westminster Bridge",
              "value": "Westminster Bridge"
            },
            {
              "label": "{{DECOY_2}}",
              "value": "{{DECOY_2}}"
            }
          ],
          "value": {
            "path": "/answer"
          },
          "variant": "mutuallyExclusive",
          "displayStyle": "chips"
        },
        {
          "id": "quiz-timer",
          "component": "Countdown",
          "seconds": 15,
          "onFinished": {
            "event": {
              "name": "timeUp"
            }
          }
        },
        {
          "id": "quiz-submit",
          "component": "Button",
          "child": "quiz-submit-label",
          "variant": "primary",
          "action": {
            "event": {
              "name": "answer",
              "context": {
                "answer": {
                  "path": "/answer"
                }
              }
            }
          }
        },
        {
          "id": "quiz-submit-label",
          "component": "Text",
          "text": "Submit"
        },
        {
          "id": "quiz-score",
          "component": "Text",
          "text": {
            "call": "formatString",
            "args": {
              "value": "Score: ${formatNumber(value: ${/score}, decimals: 0)}"
            },
            "returnType": "string"
          },
          "variant": "caption"
        }
      ]
    }
  },
  {
    "version": "v0.9",
    "updateDataModel": {
      "surfaceId": "quiz-2",
      "path": "/",
      "value": {
        "score": 1,
        "answer": []
      }
    }
  }
]
</a2ui-json>

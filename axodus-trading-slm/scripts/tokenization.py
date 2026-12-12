"""Count actual Gemma chat-template tokens without loading model weights."""
def make_counter(folder):
    from transformers import AutoTokenizer
    tok=AutoTokenizer.from_pretrained(str(folder),local_files_only=True,trust_remote_code=False)

    def count(messages):
        x=tok.apply_chat_template(messages,add_generation_prompt=False,tokenize=True,return_dict=False)
        if not isinstance(x,list) or not all(isinstance(i,int) for i in x):
            raise ValueError("Unexpected tokenizer representation")
        return len(x)
    return count
